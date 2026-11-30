import type { APIButtonComponent, APIComponentInContainer } from 'discord.js';
import { truncate, type Kit, type UiMessage } from '../../ui/index.js';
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

const OUTCOME_ICON: Record<BattleOutcome, string> = {
  victory: '🏆',
  defeat: '💀',
  draw: '⚖️',
  unknown: '❔',
};

/** Opponents drawn in the kill chart, next to our side. */
const CHART_OPPONENTS = 3;
const CHART_NAME_WIDTH = 14;

export function outcomeOf(battle: Pick<ReportBattle, 'outcome'>): BattleOutcome {
  return battle.outcome ?? 'unknown';
}

/** The tenant's own guild, else the first friendly one (an alliance tenant has no own guild). */
export function ourSide<G extends ReportGuild>(guilds: readonly G[]): G | undefined {
  return guilds.find((g) => g.is_own) ?? guilds.find((g) => g.is_friendly);
}

function outcomeLabel(ui: Kit, battle: ReportBattle): string {
  const outcome = outcomeOf(battle);
  return `${OUTCOME_ICON[outcome]} ${ui.t(`battles.outcome.${outcome}`)}`;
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
  const lines = rows.map((g) => `${chartName(g.name)} ${ui.bar(g.kills, max)}  ${ui.t.plural('battles.count.kills', g.kills)}`);
  return `\`\`\`\n${lines.join('\n')}\n\`\`\``;
}

function bestPlayer(players: readonly ReportPlayer[] | undefined): ReportPlayer | undefined {
  return [...(players ?? [])]
    .filter((p) => p.is_friendly && p.kill_fame > 0)
    .sort((a, b) => b.kill_fame - a.kill_fame)[0];
}

export interface ReportInput {
  battle: ReportBattle;
  /** Per-player rows, only in the detail (`/battle view`): they name the best player. */
  players?: readonly ReportPlayer[];
  /** The event the battle was fought under, when the detail knows it. */
  event?: { title: string } | null;
  /** Custom id of "Scout in Intel"; `null` hides it. */
  scoutId: string | null;
}

/**
 * The battle report: the poller posts it in the battles channel (server language), `/battle view`
 * and the list's "Open" answer with it privately (member language).
 */
export function battleReportView(ui: Kit, input: ReportInput): UiMessage {
  const { t } = ui;
  const { battle } = input;
  const facts: string[] = [];
  const duration = battleDuration(battle.start_time, battle.end_time);
  if (duration) facts.push(t('battles.report.duration', { duration }));
  facts.push(t.plural('battles.count.players', battle.total_players));
  facts.push(t.plural('battles.count.guilds', battle.guilds.length));
  const body = [facts.join(' · ')];
  if (input.event?.title) body.push(t('battles.report.event', { title: ui.plain(input.event.title, 80) }));

  const blocks: APIComponentInContainer[] = [];
  const chart = killChart(ui, battle);
  if (chart) blocks.push(ui.text(chart));

  const ours = ourSide(battle.guilds);
  let summary = ours
    ? t('battles.report.ours', { fame: fame(ui, ours.kill_fame), deaths: ui.num(ours.deaths) })
    : t('battles.report.totals', { fame: fame(ui, battle.total_fame), kills: ui.num(battle.total_kills) });
  const best = bestPlayer(input.players);
  if (best) summary += ` · ${t('battles.report.best', { name: ui.plain(best.name, 40) })}`;
  blocks.push(ui.text(summary));

  const buttons: APIButtonComponent[] = [ui.linkButton(t('battles.report.site'), ui.deepLink(`/battles/${battle.battle_id}`))];
  if (input.scoutId) buttons.push(ui.button({ label: t('battles.report.scout'), customId: input.scoutId }));

  return ui.card({
    tone: 'brand',
    area: t('battles.area'),
    title: t('battles.report.title', { outcome: outcomeLabel(ui, battle), date: ui.ts(battle.start_time, 'f') }),
    body: body.join('\n'),
    blocks,
    actions: [ui.row(...buttons)],
    footer: t('battles.report.footer', { id: battle.battle_id }),
  });
}

export interface ListInput {
  battles: readonly ReportBattle[];
  page: number;
  pages: number;
  /** Custom id of the page buttons. */
  pageId: (page: number) => string;
  /** Custom id of a row's "Open" button. */
  openId: (battleId: number) => string;
}

/** `/battle list`: one section per battle, each opening its report privately. */
export function battleListView(ui: Kit, input: ListInput): UiMessage {
  const { t } = ui;
  if (input.battles.length === 0) {
    return ui.notice('info', { title: t('battles.list.emptyTitle'), body: t('battles.list.emptyBody'), icon: false });
  }
  const blocks: APIComponentInContainer[] = input.battles.map((battle) => {
    const ours = ourSide(battle.guilds);
    const stats = ours
      ? [t.plural('battles.count.kills', ours.kills), t.plural('battles.count.deaths', ours.deaths)]
      : [t.plural('battles.count.kills', battle.total_kills)];
    stats.push(t.plural('battles.count.players', battle.total_players));
    const head = t('battles.list.row', {
      icon: OUTCOME_ICON[outcomeOf(battle)],
      id: battle.battle_id,
      date: ui.ts(battle.start_time, 'f'),
    });
    return ui.section(`${head}\n${stats.join(' · ')}`, ui.button({ label: t('battles.list.open'), customId: input.openId(battle.battle_id) }));
  });
  const actions = [];
  if (input.pages > 1) {
    blocks.push(ui.separator());
    actions.push(ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId }));
  }
  return ui.card({ tone: 'brand', title: t('battles.list.title'), blocks, actions });
}

/** After `/battle scout` or "Scout in Intel": what was scouted, with links to the scouts. */
export function scoutResultView(ui: Kit, battleId: number, outcomes: readonly ScoutOutcome[]): UiMessage {
  const { t } = ui;
  if (outcomes.length === 0) {
    return ui.notice('info', { title: t('battles.scout.noneTitle', { id: battleId }), body: t('battles.scout.noneBody') });
  }
  const lines = outcomes.map((o) => {
    const state = o.already_linked ? 'linked' : o.merged ? 'merged' : 'created';
    const line = t('battles.scout.line', {
      name: ui.plain(o.name, 60),
      guild: ui.plain(o.opponent_guild_name, 40),
      category: ui.plain(o.category, 20),
      players: t.plural('battles.count.players', o.player_count),
    });
    return `${line} — ${t(`battles.scout.${state}`)}`;
  });
  const seen = new Set<number>();
  const links: APIButtonComponent[] = [];
  for (const o of outcomes) {
    const id = o.scouted_comp_id;
    if (typeof id !== 'number' || seen.has(id) || links.length >= 5) continue;
    seen.add(id);
    links.push(ui.linkButton(ui.truncate(o.name, 80), ui.deepLink(`/intel/opponents/scouts/${id}`)));
  }
  return ui.notice('success', {
    title: t.plural('battles.scout.doneTitle', outcomes.length, { id: battleId }),
    body: lines.join('\n'),
    actions: links.length > 0 ? [ui.row(...links)] : undefined,
  });
}

/** The backend has no stored snapshot of the battle yet. */
export function scoutMissingView(ui: Kit, battleId: number): UiMessage {
  return ui.notice('info', {
    title: ui.t('battles.scout.missingTitle', { id: battleId }),
    body: ui.t('battles.scout.missingBody'),
  });
}
