import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import { ApiService } from './api.service';
import type {
  GuildReport,
  IntelAlliance,
  IntelComps,
  IntelFights,
  IntelKillboard,
  IntelMass,
  IntelOverview,
  IntelRivals,
  IntelPlayer,
  IntelKillers,
  IntelRoster,
  IntelWeaponRoleRow,
  PlayerReport,
  ReportLeaderboards,
  MatchupReport,
  PaginatedData,
  ScoutOutcome,
  ScoutedCompDetail,
  ScoutedCompSummary,
  SimilarityHit,
  UpdateScoutRequest,
} from '../models/api.models';

/** Filters accepted by the scout list endpoint. */
export interface ScoutListParams {
  q?: string;
  category?: string;
  guild_id?: string;
  include_archived?: boolean;
  sort?: 'saved_at' | 'threat' | 'battles';
  order?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

/**
 * The period every "our side" Intel view is computed over: a preset key, or a custom range.
 * Presets are sent as `period`; a custom range as `from`/`to` (RFC 3339).
 */
export interface IntelPeriodQuery {
  period?: string;
  from?: string;
  to?: string;
}

/** `GET /api/intel/fights`: the period, optionally narrowed to one member's fights. */
export interface IntelFightsQuery extends IntelPeriodQuery {
  participant?: number;
}

/**
 * Client for the Intel endpoints: our own overview, players, fights and comps, and the
 * enemy scout library.
 *
 * Thin by design: every method maps to one backend route and returns the
 * unwrapped payload. The scoring, merging and tallying all happen server-side,
 * because they aggregate across battles, events and comps that this client
 * never holds in full.
 */
@Injectable({ providedIn: 'root' })
export class IntelService {
  private readonly api = inject(ApiService);

  /** Paginated scout library. */
  listScouts(params: ScoutListParams = {}): Observable<PaginatedData<ScoutedCompSummary>> {
    return this.api.get<PaginatedData<ScoutedCompSummary>>('/api/intel/scouts', { ...params });
  }

  /** Full dossier for one scout. */
  getScout(id: number): Observable<ScoutedCompDetail> {
    return this.api.get<ScoutedCompDetail>(`/api/intel/scouts/${id}`);
  }

  /** Renames, annotates, re-brackets or archives a scout. */
  updateScout(id: number, body: UpdateScoutRequest): Observable<ScoutedCompDetail> {
    return this.api.patch<ScoutedCompDetail>(`/api/intel/scouts/${id}`, body);
  }

  /** Permanently removes a scout and its battle links. */
  deleteScout(id: number): Observable<void | null> {
    return this.api.delete<null>(`/api/intel/scouts/${id}`);
  }

  /**
   * Derives enemy compositions from a stored battle.
   *
   * Pass `dryRun` to preview without writing; the call is idempotent either
   * way, so re-scouting an already-linked battle is safe.
   */
  scoutBattle(battleId: number, dryRun = false): Observable<ScoutOutcome[]> {
    return this.api.post<ScoutOutcome[]>(
      `/api/intel/scouts/from-battle/${battleId}${dryRun ? '?dry_run=true' : ''}`,
    );
  }

  /** Other scouts ranked by resemblance. */
  similarScouts(id: number, limit = 5): Observable<SimilarityHit[]> {
    return this.api.get<SimilarityHit[]>(`/api/intel/scouts/${id}/similar`, { limit });
  }

  /** Scouts ranked by resemblance to one of our comps. */
  threatsToComp(compId: number, limit = 5): Observable<SimilarityHit[]> {
    return this.api.get<SimilarityHit[]>(`/api/intel/comps/${compId}/threats`, { limit });
  }

  /**
   * Member leaderboards for a window.
   *
   * Split from the full report because rankings are member-visible while the
   * surrounding report is not, so this needs only `intel.view`.
   */
  leaderboards(from?: string, to?: string): Observable<ReportLeaderboards> {
    return this.api.get<ReportLeaderboards>('/api/intel/leaderboards', { from, to });
  }

  /**
   * The full guild report for a window.
   *
   * Served from a short-lived server-side cache, so repeated views and tab
   * switches cost nothing. Omit the bounds for the last 30 days.
   */
  report(from?: string, to?: string): Observable<GuildReport> {
    return this.api.get<GuildReport>('/api/intel/report', { from, to });
  }

  /**
   * One member's intel report for a window: their roster row, a weekly
   * breakdown and their recent fights.
   *
   * Same gate as {@link IntelService.report} (`intel.report.view`), since it
   * exposes the identical per-member silver and split figures one row at a
   * time instead of buried in the roster table.
   */
  playerReport(userId: number, from?: string, to?: string): Observable<PlayerReport> {
    return this.api.get<PlayerReport>(`/api/intel/players/${userId}`, { from, to });
  }

  /** Headline numbers, previous period, weekly trend and recent fights. */
  overview(period: IntelPeriodQuery = {}): Observable<IntelOverview> {
    return this.api.get<IntelOverview>('/api/intel/overview', { ...period });
  }

  /** The comps we fielded, with record and matchups. */
  comps(period: IntelPeriodQuery = {}): Observable<IntelComps> {
    return this.api.get<IntelComps>('/api/intel/comps', { ...period });
  }

  /** Who kills us and whom we kill over a period. Needs `intel.opponents.view`. */
  killers(period: IntelPeriodQuery = {}): Observable<IntelKillers> {
    return this.api.get<IntelKillers>('/api/intel/killers', { ...period });
  }

  /**
   * Every fight of the period with first blood, healers lost and duration, plus kill timing.
   * `participant` keeps the fights one member took part in (anyone but yourself needs
   * `intel.report.view`).
   */
  fights(query: IntelFightsQuery = {}): Observable<IntelFights> {
    return this.api.get<IntelFights>('/api/intel/fights', { ...query });
  }

  /** When, how long and who masses: rhythm, sessions, turnout and member presence. */
  mass(period: IntelPeriodQuery = {}): Observable<IntelMass> {
    return this.api.get<IntelMass>('/api/intel/mass', { ...period });
  }

  /** Our record against every enemy guild and alliance met over the period. */
  rivals(period: IntelPeriodQuery = {}): Observable<IntelRivals> {
    return this.api.get<IntelRivals>('/api/intel/rivals', { ...period });
  }

  /** Our kills and deaths over the period: timing, killers, losses and item power. */
  killboard(period: IntelPeriodQuery = {}): Observable<IntelKillboard> {
    return this.api.get<IntelKillboard>('/api/intel/killboard', { ...period });
  }

  /** Each guild of our side over the period, and our record alone or together. */
  alliance(period: IntelPeriodQuery = {}): Observable<IntelAlliance> {
    return this.api.get<IntelAlliance>('/api/intel/alliance', { ...period });
  }

  /** The static weapon → role table battle analytics classify players with. */
  weaponRoles(): Observable<IntelWeaponRoleRow[]> {
    return this.api.get<IntelWeaponRoleRow[]>('/api/intel/weapon-roles');
  }

  /** Guild members with their combat record; members without `intel.report.view` get only themselves. */
  roster(period: IntelPeriodQuery = {}): Observable<IntelRoster> {
    return this.api.get<IntelRoster>('/api/intel/roster', { ...period });
  }

  /** One member's page: weekly trend, fights, weapons, builds and comps. */
  rosterMember(userId: number, period: IntelPeriodQuery = {}): Observable<IntelPlayer> {
    return this.api.get<IntelPlayer>(`/api/intel/roster/${userId}`, { ...period });
  }

  /** Recomputes the report, bypassing the cache. Officer-only. */
  refreshReport(from?: string, to?: string): Observable<GuildReport> {
    return this.api.post<GuildReport>(
      `/api/intel/report/refresh${from ? `?from=${from}&to=${to ?? ''}` : ''}`,
    );
  }

  /** The full matchup matrix, optionally narrowed to one scout. */
  matchups(scoutId?: number): Observable<MatchupReport> {
    return this.api.get<MatchupReport>('/api/intel/matchups', { scout_id: scoutId });
  }
}
