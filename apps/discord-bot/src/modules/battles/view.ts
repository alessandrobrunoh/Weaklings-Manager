import type { APIButtonComponent, APIComponentInContainer } from 'discord.js';
import { truncate, type Kit, type SelectOption, type UiMessage } from '../../ui/index.js';
import type { BattleOutcome, ScoutOutcome } from './api.js';

/**
 * The fields of a battle the report and the list read. Both the generated API type and the
 * poller's list items satisfy it.
 */
export interface ReportGuild {
  name: string;
  players: number;
  kills: number;
  deaths: number;
  kill_fame: number;
  /** Backend verdict: on the tenant's side (its own guild, an ally, the alliance). */
  is_friendly?: boolean;
  /** Backend verdict: the tenant's own guild. */
  is_own?: boolean;
}

export interface ReportBattle {
  battle_id: number;
  start_time: string;
  end_time: string;
  total_players: number;
  total_kills: number;
  total_fame: number;
  guilds: readonly ReportGuild[];
  /** Decided by the backend; a battle without one is `unknown`, never guessed from names. */
  outcome?: BattleOutcome | null;
}

export interface ReportPlayer {
  name: string;
  kill_fame: number;
  is_friendly?: boolean;
}

/** The list filters `GET api/battles` accepts (`outcome=`); `all` sends none. */
export const LIST_FILTERS = ['all', 'victory', 'defeat'] as const;
export type ListFilter = (typeof LIST_FILTERS)[number];

export const OUTCOME_ICON: Record<BattleOutcome, string> = {
  victory: '🏆',
  defeat: '💀',
  draw: '⚖️',
  unknown: '❔',
};

const FILTER_ICON: Record<ListFilter, string | undefined> = {
  all: undefined,
  victory: '🏆',
  defeat: '💀',
};

/** Words players use as they are in Italian and English, so they are not copy. */
const SCOUT_LABEL = '🔎 Scout';
const MVP = '🌟 MVP';

/** Opponents drawn in the kill chart, next to our side. */
const CHART_OPPONENTS = 3;
const CHART_NAME_WIDTH = 14;
/** Distinct scouted comps offered in the "Open a comp" select. */
const MAX_SCOUT_OPTIONS = 25;

export function outcomeOf(battle: Pick<ReportBattle, 'outcome'>): BattleOutcome {
  return battle.outcome ?? 'unknown';
}

/** The tenant's own guild, else the first friendly one (an alliance tenant has no own guild). */
export function ourSide<G extends ReportGuild>(guilds: readonly G[]): G | undefined {
  return guilds.find((g) => g.is_own) ?? guilds.find((g) => g.is_friendly);
}

/** `18 min` or `1 h 42 min`; `null` when the backend does not know the end. */
export function battleDuration(start: string, end: string): string | null {
  const ms = Date.parse(end) - Date.parse(start);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Kill fame, short past a million: `12,4 M` in Italian, `12.4 M` in English. */
export function fame(ui: Kit, value: number): string {
  return value >= 1_000_000 ? `${ui.num(value / 1_000_000, 1)} M` : ui.num(value, 0);
}

/** A guild name for the monospace chart: no backticks (they would close the block), one width. */
function chartName(name: string): string {
  return truncate(name.replace(/`/g, "'").replace(/\s+/g, ' ').trim(), CHART_NAME_WIDTH).padEnd(CHART_NAME_WIDTH);
}

function killChart(ui: Kit, battle: ReportBattle): string | null {
  const ours = ourSide(battle.guilds);
  const opponents = battle.guilds
    .filter((g) => !g.is_friendly && g !== ours)
    .sort((a, b) => b.kills - a.kills || b.kill_fame - a.kill_fame)
    .slice(0, CHART_OPPONENTS);
  const rows = ours ? [ours, ...opponents] : opponents;
  if (rows.length === 0) return null;
  const max = Math.max(...rows.map((g) => g.kills), 0);
  const width = String(max).length;
  const lines = rows.map((g) => `${chartName(g.name)} ${ui.bar(g.kills, max)}  ${String(g.kills).padStart(width)}`);
  return `\`\`\`\n${lines.join('\n')}\n\`\`\``;
}

function bestPlayer(players: readonly ReportPlayer[] | undefined): ReportPlayer | undefined {
  return [...(players ?? [])]
    .filter((p) => p.is_friendly && p.kill_fame > 0)
    .sort((a, b) => b.kill_fame - a.kill_fame)[0];
}

export interface ReportInput {
  battle: ReportBattle;
  /** Per-player rows, only in the detail (`/battle id:`): they name the best player. */
  players?: readonly ReportPlayer[];
  /** The event the battle was fought under, when the detail knows it. */
  event?: { title: string } | null;
  /** Custom id of "Scout"; `null` hides it. */
  scoutId: string | null;
}

/**
 * The battle report: the poller posts it in the battles channel (server language), `/battle id:`
 * and the list's "Open" answer with it privately (member language).
 */
export function battleReportView(ui: Kit, input: ReportInput): UiMessage {
  const { t } = ui;
  const { battle } = input;
  const outcome = outcomeOf(battle);

  const when = [t('battles.report.when', { date: ui.ts(battle.start_time, 'f') })];
  const duration = battleDuration(battle.start_time, battle.end_time);
  if (duration) when.push(t('battles.report.duration', { duration }));

  const people: string[] = [];
  if (input.event?.title) people.push(t('battles.report.event', { title: ui.plain(input.event.title, 80) }));
  people.push(t.plural('battles.count.players', battle.total_players), t.plural('battles.count.guilds', battle.guilds.length));

  const lines = [`### ${when.join(' · ')}`, people.join(' · ')];
  const chart = killChart(ui, battle);
  if (chart) lines.push(chart);

  const ours = ourSide(battle.guilds);
  let summary = ours
    ? t('battles.report.ours', { fame: fame(ui, ours.kill_fame), deaths: ui.num(ours.deaths) })
    : t('battles.report.totals', { fame: fame(ui, battle.total_fame), kills: ui.num(battle.total_kills) });
  const best = bestPlayer(input.players);
  if (best) summary += ` · ${MVP} **${ui.plain(best.name, 40)}**`;
  lines.push(summary);

  const buttons: APIButtonComponent[] = [ui.linkButton(t('battles.report.site'), ui.deepLink(`/battles/${battle.battle_id}`))];
  if (input.scoutId) buttons.push(ui.button({ label: SCOUT_LABEL, customId: input.scoutId }));

  return ui.card({
    tone: 'brand',
    area: t('battles.area'),
    headerExtra: [`#${battle.battle_id}`],
    title: `${OUTCOME_ICON[outcome]} ${t(`battles.outcome.${outcome}`)}`,
    titleLevel: 2,
    body: lines.join('\n'),
    blocks: [ui.separator()],
    actions: [ui.row(...buttons)],
  });
}

export interface ListInput {
  battles: readonly ReportBattle[];
  page: number;
  pages: number;
  filter: ListFilter;
  /** Custom id of the page buttons (they keep the filter). */
  pageId: (page: number) => string;
  /** Custom id of the filter select. */
  filterId: string;
  /** Custom id of a row's "Open" button. */
  openId: (battleId: number) => string;
}

function filterSelect(ui: Kit, input: Pick<ListInput, 'filter' | 'filterId'>) {
  const options: SelectOption[] = LIST_FILTERS.map((filter) => ({
    label: ui.t(`battles.list.filter.${filter}`),
    value: filter,
    emoji: FILTER_ICON[filter],
    default: filter === input.filter,
  }));
  return ui.selectRow({ customId: input.filterId, placeholder: ui.t('battles.list.filter.placeholder'), options });
}

/** `/battle` without an id: one section per battle, each opening its report privately. */
export function battleListView(ui: Kit, input: ListInput): UiMessage {
  const { t } = ui;
  if (input.battles.length === 0) {
    if (input.filter === 'all') {
      return ui.card({
        tone: 'info',
        area: t('battles.list.area'),
        compact: true,
        title: t('battles.list.emptyTitle'),
        body: t('battles.list.emptyBody'),
      });
    }
    return ui.card({
      tone: 'info',
      area: t('battles.list.area'),
      compact: true,
      title: t('battles.list.emptyFilteredTitle'),
      body: t('battles.list.emptyFilteredBody'),
      actions: [filterSelect(ui, input)],
    });
  }
  const blocks: APIComponentInContainer[] = [ui.separator()];
  for (const battle of input.battles) {
    const ours = ourSide(battle.guilds);
    const stats = ours
      ? t('battles.list.statsOurs', { kills: ui.num(ours.kills), deaths: ui.num(ours.deaths), players: ui.num(battle.total_players) })
      : t('battles.list.statsTotal', { kills: ui.num(battle.total_kills), players: ui.num(battle.total_players) });
    const head = t('battles.list.row', {
      icon: OUTCOME_ICON[outcomeOf(battle)],
      id: battle.battle_id,
      date: ui.ts(battle.start_time, 'f'),
    });
    blocks.push(ui.section(`${head}\n${stats}`, ui.button({ label: t('battles.list.open'), customId: input.openId(battle.battle_id) })));
  }
  blocks.push(ui.separator());
  const actions = [filterSelect(ui, input)];
  if (input.pages > 1) actions.push(ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId }));
  return ui.card({ tone: 'brand', area: t('battles.list.area'), title: t('battles.list.title'), titleLevel: 2, blocks, actions });
}

export interface ScoutResultInput {
  /** Custom id of the "Open a comp" select; `null` leaves it out. */
  openId: string | null;
}

/** After "Scout": what was scouted, with a select that opens each scouted comp. */
export function scoutResultView(ui: Kit, battleId: number, outcomes: readonly ScoutOutcome[], input: ScoutResultInput = { openId: null }): UiMessage {
  const { t } = ui;
  if (outcomes.length === 0) {
    return ui.card({
      tone: 'info',
      area: t('common.modules.intel'),
      compact: true,
      title: t('battles.scout.noneTitle'),
      body: t('battles.scout.noneBody', { id: battleId }),
    });
  }
  const lines = outcomes.map((o) => {
    const vars = {
      name: ui.plain(o.name, 60),
      guild: ui.plain(o.opponent_guild_name, 40),
      category: ui.plain(o.category, 20),
      players: ui.num(o.player_count),
    };
    if (o.already_linked) return t('battles.scout.linked', vars);
    return t(o.merged ? 'battles.scout.merged' : 'battles.scout.created', vars);
  });

  const seen = new Set<number>();
  const options: SelectOption[] = [];
  for (const o of outcomes) {
    const id = o.scouted_comp_id;
    if (typeof id !== 'number' || seen.has(id) || options.length >= MAX_SCOUT_OPTIONS) continue;
    seen.add(id);
    options.push({ label: o.name, value: String(id), description: o.opponent_guild_name });
  }
  const actions = input.openId && options.length > 0
    ? [ui.selectRow({ customId: input.openId, placeholder: t('battles.scout.open'), options })]
    : undefined;

  return ui.card({
    tone: 'success',
    area: t('common.modules.intel'),
    compact: true,
    title: t.plural('battles.scout.doneTitle', outcomes.length, { id: battleId }),
    body: lines.join('\n'),
    actions,
  });
}

/** The backend has no stored snapshot of the battle yet; "Try again" scouts it again. */
export function scoutMissingView(ui: Kit, battleId: number, retryId: string): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'info',
    area: t('common.modules.intel'),
    compact: true,
    title: t('battles.scout.missingTitle', { id: battleId }),
    body: t('battles.scout.missingBody'),
    actions: [ui.row(ui.button({ label: t('battles.scout.retry'), customId: retryId }))],
  });
}
