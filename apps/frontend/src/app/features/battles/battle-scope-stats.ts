import type { BattleSummary, FightListItem } from '../../core/models/api.models';

/** Headline numbers of the Battles page, summed over the rows currently loaded (one page). */
export interface BattleScopeStats {
  readonly battles: number;
  /** Personal tab: matched battles. Guild tab: unused (see `peakPlayers`). */
  readonly players: number;
  /** Guild tab: players in the largest fight on the page; summing fights would count people twice. */
  readonly peakPlayers: number;
  readonly kills: number;
  readonly deaths: number;
  readonly fame: number;
  readonly victories: number;
  readonly defeats: number;
}

export function emptyScopeStats(): BattleScopeStats {
  return {
    battles: 0,
    players: 0,
    peakPlayers: 0,
    kills: 0,
    deaths: 0,
    fame: 0,
    victories: 0,
    defeats: 0,
  };
}

/**
 * Folds the caller's own line of each battle on the page (`personal`, sent by
 * `GET /api/battles/me`) into scope stats. Battles without that line are skipped. No request
 * per battle: the page used to fetch every battle's detail to find the player in it.
 */
export function buildPersonalScopeStats(battles: readonly BattleSummary[]): BattleScopeStats {
  return battles.reduce<BattleScopeStats>((stats, battle) => {
    const line = battle.personal;
    if (!line) return stats;
    return {
      ...stats,
      battles: stats.battles + 1,
      players: stats.players + 1,
      kills: stats.kills + line.kills,
      deaths: stats.deaths + line.deaths,
      fame: stats.fame + line.kill_fame,
      victories: stats.victories + (battle.outcome === 'victory' ? 1 : 0),
      defeats: stats.defeats + (battle.outcome === 'defeat' ? 1 : 0),
    };
  }, emptyScopeStats());
}

/** Folds the fights of the current page into scope stats. Deaths are used when the API sends them. */
export function buildGuildScopeStats(fights: readonly FightListItem[]): BattleScopeStats {
  return fights.reduce<BattleScopeStats>(
    (stats, fight) => ({
      ...stats,
      battles: stats.battles + 1,
      peakPlayers: Math.max(stats.peakPlayers, fight.total_players),
      kills: stats.kills + fight.total_kills,
      deaths: stats.deaths + (fight.total_deaths ?? 0),
      fame: stats.fame + fight.total_fame,
      victories: stats.victories + (fight.outcome.outcome === 'victory' ? 1 : 0),
      defeats: stats.defeats + (fight.outcome.outcome === 'defeat' ? 1 : 0),
    }),
    emptyScopeStats(),
  );
}
