import type { Kit, UiMessage } from '../../ui/index.js';
import { multiplierOf, type ProgressionLeaderboardEntry, type ProgressionView } from './api.js';

/** What `/xp adjust` changes. */
export const ADJUST_MODES = ['add', 'set', 'level', 'multiplier'] as const;
export type AdjustMode = (typeof ADJUST_MODES)[number];

function seasonArea(ui: Kit, view: Pick<ProgressionView, 'season'>): string {
  return view.season?.name
    ? ui.t('progression.season.area', { season: ui.plain(view.season.name, 60) })
    : ui.t('progression.season.areaNone');
}

export interface RankInput {
  /** Whose rank it is, for the title. */
  discordId: string;
  view: ProgressionView;
  /** Members ranked this season, when the reader may see the leaderboard. */
  total: number | null;
}

/** `/rank` and `/me rank`: level, the XP bar, the position and what is left to the next level. */
export function rankView(ui: Kit, input: RankInput): UiMessage {
  const { t } = ui;
  const { view } = input;
  if (!view.season) {
    return ui.notice('info', { title: t('progression.rankView.noSeasonTitle'), body: t('progression.rankView.noSeasonBody') });
  }
  const atTop = view.next_level_at <= 0;
  const xp = ui.num(view.xp, 0);
  const lines = [
    atTop
      ? `\`${ui.bar(1, 1)}\` ${t('progression.rankView.xpMax', { xp })}`
      : `\`${ui.bar(view.xp, view.next_level_at)}\` ${t('progression.rankView.xp', { xp, next: ui.num(view.next_level_at, 0) })}`,
  ];
  const facts: string[] = [];
  if (typeof view.rank === 'number' && view.rank > 0) {
    facts.push(
      input.total !== null
        ? t('progression.rankView.positionOf', { rank: view.rank, total: input.total })
        : t('progression.rankView.position', { rank: view.rank }),
    );
  }
  const multiplier = multiplierOf(view);
  if (multiplier !== 1) facts.push(t('progression.rankView.multiplier', { multiplier: ui.num(multiplier) }));
  if (facts.length > 0) lines.push(facts.join(' · '));

  return ui.card({
    tone: 'brand',
    area: seasonArea(ui, view),
    title: t('progression.rankView.title', { user: ui.mention.user(input.discordId), level: view.level }),
    body: lines.join('\n'),
    footer: atTop
      ? t('progression.rankView.maxLevel')
      : t('progression.rankView.toNext', { xp: ui.num(Math.max(0, view.xp_to_next), 0), level: view.level + 1 }),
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
}

const MEDALS = ['🥇', '🥈', '🥉'];

/** `/leaderboard`: one page of the season ranking, and always the reader's own position. */
export function leaderboardView(ui: Kit, input: LeaderboardInput): UiMessage {
  const { t } = ui;
  if (input.entries.length === 0 && input.page <= 1) {
    return ui.notice('info', { title: t('progression.board.emptyTitle'), body: t('progression.board.emptyBody'), icon: false });
  }
  const you = t('progression.board.you');
  const youLine = (rank: number, level: number, xp: number) =>
    t('progression.board.youLine', { rank, you, level, xp: ui.num(xp, 0) });

  const lines = input.entries.map((entry) => {
    if (entry.user_id === input.userId) return youLine(entry.rank, entry.level, entry.xp);
    const place = entry.rank >= 1 && entry.rank <= 3 ? MEDALS[entry.rank - 1] : `${entry.rank}.`;
    return t('progression.board.line', { place, name: ui.plain(entry.username, 40), level: entry.level, xp: ui.num(entry.xp, 0) });
  });
  const onPage = input.entries.some((entry) => entry.user_id === input.userId);
  if (!onPage && input.me && typeof input.me.rank === 'number' && input.me.rank > 0) {
    lines.push('', youLine(input.me.rank, input.me.level, input.me.xp));
  }

  const actions = input.pages > 1 ? [ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId })] : [];
  return ui.card({
    tone: 'brand',
    title: input.season
      ? t('progression.board.title', { season: ui.plain(input.season, 60) })
      : t('progression.board.titleNone'),
    body: lines.join('\n'),
    blocks: actions.length > 0 ? [ui.separator()] : [],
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
}

/** The officer's confirmation after `/xp adjust`. */
export function adjustedView(ui: Kit, input: AdjustedInput): UiMessage {
  const { t } = ui;
  let change: string;
  switch (input.mode) {
    case 'add':
      change = t('progression.adjusted.add', { sign: input.value < 0 ? '−' : '+', amount: ui.num(Math.abs(input.value), 0) });
      break;
    case 'set':
      change = t('progression.adjusted.set', { amount: ui.num(input.value, 0) });
      break;
    case 'level':
      change = t('progression.adjusted.level', { level: input.value });
      break;
    case 'multiplier':
      change = input.until
        ? t('progression.adjusted.multiplierUntil', { multiplier: ui.num(input.value), until: ui.ts(input.until, 'R') })
        : t('progression.adjusted.multiplier', { multiplier: ui.num(input.value) });
      break;
  }
  const facts = [
    change,
    t('progression.adjusted.reason', { reason: ui.plain(input.reason, 200) }),
    t('progression.adjusted.now', { level: input.result.level, xp: ui.num(input.result.xp, 0) }),
  ];
  return ui.notice('success', {
    title: t('progression.adjusted.title', { user: ui.mention.user(input.discordId) }),
    body: facts.join(' · '),
  });
}

/** Why an `/xp adjust` value is refused, or `null` when it is fine. */
export function invalidAdjustment(mode: AdjustMode, value: number, days: number | null): 'add' | 'set' | 'level' | 'multiplier' | 'days' | null {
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

export function invalidView(ui: Kit, reason: NonNullable<ReturnType<typeof invalidAdjustment>>): UiMessage {
  return ui.notice('warning', { title: ui.t('progression.invalid.title'), body: ui.t(`progression.invalid.${reason}`) });
}

export function notMemberView(ui: Kit, discordId: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('progression.notMember.title', { user: ui.mention.user(discordId) }),
    body: ui.t('progression.notMember.body'),
  });
}
