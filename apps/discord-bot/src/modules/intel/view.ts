import type { APIActionRowComponent, APIComponentInContainer, APIComponentInMessageActionRow } from 'discord.js';
import type { Kit, SelectOption, UiMessage } from '../../ui/index.js';
import { fame } from '../battles/view.js';
import { PERIODS, type EnemyRow, type FightSummary, type GuildReport, type PlayerReport, type ScoutDetail } from './api.js';

type ActionRow = APIActionRowComponent<APIComponentInMessageActionRow>;

/** Threats and fights listed in Discord; the rest is on the website. */
const MAX_THREATS = 3;
const MAX_FIGHTS = 5;
/** Threats offered in the "Open a threat" select. */
const MAX_THREAT_OPTIONS = 10;
/** Roles and weapons named on a scout card. */
const MAX_WEAPONS = 6;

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

/** The period select: `7 / 30 / 90 days`, the current one marked. */
export function periodSelect(ui: Kit, customId: string, days: number): ActionRow {
  const options: SelectOption[] = PERIODS.map((d) => ({
    label: ui.t.plural('intel.periods.days', d),
    value: String(d),
    default: d === days,
  }));
  return ui.selectRow({ customId, placeholder: ui.t('intel.periods.placeholder'), options });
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

export interface GuildReportInput {
  /** The window in days, marked in the period select. */
  days: number;
  /** Custom id of the period select. */
  periodId: string;
  /** Custom id of the "Open a threat" select. */
  threatId: string;
}

/** `/intel`: the headline numbers, the top threats, the period and a select per threat. */
export function guildReportView(ui: Kit, report: GuildReport, input: GuildReportInput): UiMessage {
  const { t } = ui;
  const o = report.overview;
  const periodRow = periodSelect(ui, input.periodId, input.days);
  if (o.fights === 0) {
    return ui.card({
      tone: 'info',
      area: t('common.modules.intel'),
      compact: true,
      title: t.plural('intel.report.emptyTitle', input.days),
      actions: [periodRow],
    });
  }

  const head = [
    `### ${period(ui, report.from, report.to)}`,
    recordLine(ui, o),
    t('intel.report.combat', {
      kd: ui.num(o.kill_death_ratio, 2),
      fame: fame(ui, o.kill_fame),
      ours: ui.num(o.avg_item_power, 0),
      theirs: ui.num(o.enemy_avg_item_power, 0),
    }),
    `-# ${t('intel.report.extra', { deaths: ui.num(o.deaths), silver: ui.silver(o.silver_lost), streak: o.win_streak })}`,
  ];

  const ranked = [...report.enemies].sort((a, b) => b.threat_score - a.threat_score);
  const lower = [t('intel.report.threats'), ui.list(ranked.slice(0, MAX_THREATS).map((e) => threatLine(ui, e)), t('intel.report.noThreats'))];
  if (o.best_fight) lower.push(`-# ${bestLine(ui, o.best_fight)}`);

  const actions: ActionRow[] = [periodRow];
  const threats = ranked.slice(0, MAX_THREAT_OPTIONS);
  if (threats.length > 0) {
    actions.push(ui.selectRow({
      customId: input.threatId,
      placeholder: t('intel.report.openThreat'),
      options: threats.map((e) => ({ label: e.name, value: String(e.scouted_comp_id), description: e.opponent_guild_name })),
    }));
  }

  const blocks: APIComponentInContainer[] = [ui.separator(), ui.text(lower.join('\n'))];
  return ui.card({
    tone: 'brand',
    area: t('common.modules.intel'),
    title: t('intel.report.title'),
    titleLevel: 2,
    body: head.join('\n'),
    blocks,
    actions,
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

export interface PlayerReportInput {
  days: number;
  periodId: string;
}

/** `/intel user:`: one member's record, their last fights, the period and a link to their page. */
export function playerReportView(ui: Kit, report: PlayerReport, input: PlayerReportInput): UiMessage {
  const { t } = ui;
  const m = report.member;
  const wins = report.weekly.reduce((sum, w) => sum + w.wins, 0);
  const losses = report.weekly.reduce((sum, w) => sum + w.losses, 0);
  const name = report.albion_name ? ui.plain(report.albion_name, 40) : ui.plain(report.username, 40);
  const site = ui.row(ui.openOnSite(`/intel/players/${report.user_id}`, t('intel.player.button')));

  const head = [`### ${period(ui, report.from, report.to)}`, recordLine(ui, { fights: m.fights, wins, losses })];
  if (!report.linked) {
    head.push(`-# ${t('intel.player.unlinked')}`);
    return ui.card({
      tone: 'brand',
      area: t('common.modules.intel'),
      title: t('intel.player.title', { name }),
      titleLevel: 2,
      body: head.join('\n'),
      actions: [periodSelect(ui, input.periodId, input.days), site],
    });
  }

  head.push(
    t('intel.player.combat', { kd: ui.num(m.kill_death_ratio, 2), kills: ui.num(m.kills), deaths: ui.num(m.deaths), fame: fame(ui, m.kill_fame) }),
    `-# ${t('intel.player.activity', {
      signed: ui.num(m.events_signed),
      fill: percent(ui, m.fill_rate),
      silver: ui.silver(m.silver_lost),
      streak: report.win_streak,
    })}`,
  );
  const fights = report.recent_fights.slice(0, MAX_FIGHTS).map((f) => fightLine(ui, f));
  return ui.card({
    tone: 'brand',
    area: t('common.modules.intel'),
    title: t('intel.player.title', { name }),
    titleLevel: 2,
    body: head.join('\n'),
    blocks: [ui.separator(), ui.text(`${t('intel.player.recent')}\n${ui.list(fights, t('intel.player.noFights'))}`)],
    actions: [periodSelect(ui, input.periodId, input.days), site],
  });
}

export function notMemberView(ui: Kit, discordId: string): UiMessage {
  return ui.card({
    tone: 'warning',
    area: ui.t('common.modules.intel'),
    compact: true,
    title: ui.t('intel.player.notMemberTitle', { user: ui.mention.user(discordId) }),
  });
}

/** `Tank 4 · Healer 3`, most first. */
function histogram(ui: Kit, counts: Readonly<Record<string, number>>, max: number): string {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([name, count]) => `${ui.plain(name, 40)} ${count}`)
    .join(' · ');
}

/** A scouted enemy comp, opened from the guild report's threats or a battle's scout result. */
export function scoutView(ui: Kit, scout: ScoutDetail): UiMessage {
  const { t } = ui;
  const guild = ui.plain(scout.opponent_guild_name, 40);
  const category = ui.plain(scout.category, 20);
  const lines = [
    `### ${scout.opponent_alliance_name
      ? t('intel.scout.alliance', { guild, alliance: ui.plain(scout.opponent_alliance_name, 40), category })
      : t('intel.scout.guild', { guild, category })}`,
    t('intel.scout.stats', { players: ui.num(scout.player_count), ip: ui.num(scout.avg_ip, 0), battles: ui.num(scout.source_battle_count) }),
  ];
  const roles = histogram(ui, scout.roles, MAX_WEAPONS);
  if (roles) lines.push(t('intel.scout.roles', { roles }));
  const weapons = histogram(ui, scout.weapons, MAX_WEAPONS);
  if (weapons) lines.push(t('intel.scout.weapons', { weapons }));
  const wins = scout.matchups.reduce((sum, m) => sum + m.wins, 0);
  const losses = scout.matchups.reduce((sum, m) => sum + m.losses, 0);
  if (wins + losses > 0) lines.push(t('intel.scout.record', { wins, losses }));
  if (scout.recommended_counter) lines.push(t('intel.scout.counter', { name: ui.plain(scout.recommended_counter.comp_name, 60) }));
  lines.push(`-# ${t('intel.scout.seen', { date: ui.ts(scout.saved_at, 'd') || '—' })}`);
  return ui.card({
    tone: 'brand',
    area: t('common.modules.intel'),
    title: t('intel.scout.title', { name: ui.plain(scout.name, 80) }),
    titleLevel: 2,
    body: lines.join('\n'),
    actions: [ui.row(ui.openOnSite(`/intel/opponents/scouts/${scout.id}`, t('intel.scout.button')))],
  });
}
