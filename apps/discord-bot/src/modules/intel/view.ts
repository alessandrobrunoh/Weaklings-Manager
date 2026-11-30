import type { APIComponentInContainer } from 'discord.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import { fame } from '../battles/view.js';
import type { EnemyRow, FightSummary, GuildReport, PlayerReport } from './api.js';

/** Threats and fights listed in Discord; the rest is on the website. */
const MAX_THREATS = 3;
const MAX_FIGHTS = 5;

function period(ui: Kit, from: string, to: string): string {
  return ui.t('intel.period', { from: ui.ts(from, 'd'), to: ui.ts(to, 'd') });
}

function percent(ui: Kit, value: number): string {
  return ui.num(Number.isFinite(value) ? value : 0, 0);
}

function recordLine(ui: Kit, input: { fights: number; wins: number; losses: number }): string {
  const decided = input.wins + input.losses;
  return ui.t('intel.record', {
    fights: ui.num(input.fights),
    wins: ui.num(input.wins),
    losses: ui.num(input.losses),
    rate: percent(ui, decided > 0 ? (input.wins / decided) * 100 : 0),
  });
}

function combatLine(ui: Kit, input: { kills: number; deaths: number; kill_death_ratio: number; kill_fame: number }): string {
  return ui.t('intel.combat', {
    kills: ui.num(input.kills),
    deaths: ui.num(input.deaths),
    kd: ui.num(input.kill_death_ratio, 2),
    fame: fame(ui, input.kill_fame),
  });
}

function threatLine(ui: Kit, enemy: EnemyRow): string {
  return ui.t('intel.report.threat', {
    name: ui.plain(enemy.name, 40),
    guild: ui.plain(enemy.opponent_guild_name, 40),
    wins: enemy.wins,
    losses: enemy.losses,
    date: ui.ts(enemy.last_seen, 'd') || '—',
  });
}

function bestLine(ui: Kit, fight: FightSummary): string {
  const vars = { date: ui.ts(fight.started_at, 'd') || '—', kills: fight.kills, deaths: fight.deaths };
  return fight.opponent
    ? ui.t('intel.report.best', { ...vars, opponent: ui.plain(fight.opponent, 40) })
    : ui.t('intel.report.bestUnknown', vars);
}

/** `/intel report`: the headline numbers, the top threats and a link to the full report. */
export function guildReportView(ui: Kit, report: GuildReport): UiMessage {
  const { t } = ui;
  const o = report.overview;
  const link = ui.row(ui.openOnSite('/intel', t('intel.report.button')));
  if (o.fights === 0) {
    return ui.notice('info', { title: t('intel.report.emptyTitle'), body: t('intel.report.emptyBody'), icon: false, actions: [link] });
  }

  const head = [
    recordLine(ui, o),
    combatLine(ui, o),
    t('intel.report.power', {
      ours: ui.num(o.avg_item_power, 0),
      theirs: ui.num(o.enemy_avg_item_power, 0),
      silver: ui.silver(o.silver_lost),
      streak: o.win_streak,
    }),
  ];

  const threats = [...report.enemies].sort((a, b) => b.threat_score - a.threat_score).slice(0, MAX_THREATS);
  const lower = [t('intel.report.threats'), ui.list(threats.map((e) => threatLine(ui, e)), t('intel.report.noThreats'))];
  if (o.best_fight) lower.push('', bestLine(ui, o.best_fight));

  const blocks: APIComponentInContainer[] = [ui.separator(), ui.text(lower.join('\n'))];
  return ui.card({
    tone: 'brand',
    title: `${t('intel.report.title')} · ${period(ui, report.from, report.to)}`,
    body: head.join('\n'),
    blocks,
    actions: [link],
  });
}

function fightLine(ui: Kit, fight: FightSummary): string {
  return ui.t('intel.player.fight', {
    icon: fight.is_win ? '🏆' : '💀',
    date: ui.ts(fight.started_at, 'd') || '—',
    opponent: fight.opponent ? ui.plain(fight.opponent, 40) : ui.t('intel.player.unknownOpponent'),
    kills: fight.kills,
    deaths: fight.deaths,
  });
}

/** `/intel player user:`: one member's record, their last fights and a link to their page. */
export function playerReportView(ui: Kit, report: PlayerReport): UiMessage {
  const { t } = ui;
  const m = report.member;
  const wins = report.weekly.reduce((sum, w) => sum + w.wins, 0);
  const losses = report.weekly.reduce((sum, w) => sum + w.losses, 0);
  const name = report.albion_name
    ? `${ui.plain(report.albion_name, 40)} (${ui.plain(report.username, 40)})`
    : ui.plain(report.username, 40);

  const head = [
    recordLine(ui, { fights: m.fights, wins, losses }),
    combatLine(ui, m),
    t('intel.player.activity', {
      signed: ui.num(m.events_signed),
      fill: percent(ui, m.fill_rate),
      silver: ui.silver(m.silver_lost),
      streak: report.win_streak,
    }),
  ];
  const fights = report.recent_fights.slice(0, MAX_FIGHTS).map((f) => fightLine(ui, f));
  return ui.card({
    tone: 'brand',
    title: `${name} · ${period(ui, report.from, report.to)}`,
    body: head.join('\n'),
    blocks: [ui.separator(), ui.text(`${t('intel.player.recent')}\n${ui.list(fights, t('intel.player.noFights'))}`)],
    actions: [ui.row(ui.openOnSite(`/intel/players/${report.user_id}`, t('intel.player.button')))],
    footer: report.linked ? undefined : t('intel.player.unlinked'),
  });
}

export function notMemberView(ui: Kit, discordId: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('intel.player.notMemberTitle', { user: ui.mention.user(discordId) }),
    body: ui.t('intel.player.notMemberBody'),
  });
}
