import { ApiError, type ActorApi } from '../../framework/index.js';
import type {
  AlbionLinkStatus,
  AlbionSearchResult,
  ApplicationView,
  GuildSettingsView,
  TicketView,
  TrialDecisionView,
  TrialView,
} from '../../api/types.js';

export type { ApplicationView, GuildSettingsView, TicketView, TrialDecisionView, TrialView };

/** The settings as the member reads them: the backend answers 403 without `admin.settings.manage`. */
export function settingsAsMember(api: ActorApi): Promise<GuildSettingsView> {
  return api.get<GuildSettingsView>('api/admin/settings');
}

export function updateSettingsAsMember(api: ActorApi, body: Partial<GuildSettingsView>): Promise<GuildSettingsView> {
  return api.put<GuildSettingsView>('api/admin/settings', body);
}

// ── Applications ────────────────────────────────────────────────────────────

/** The member's open application, if any. */
export function activeApplication(api: ActorApi): Promise<ApplicationView | null> {
  return api.get<ApplicationView | null>('api/applications/active');
}

/** The member's most recent application, whatever its state; `null` when it cannot be read. */
export async function latestApplication(api: ActorApi): Promise<ApplicationView | null> {
  try {
    return await api.get<ApplicationView | null>('api/applications/latest');
  } catch {
    return null;
  }
}

export function createApplication(
  api: ActorApi,
  body: { channel_id: string; username: string; ingame_name: string | null },
): Promise<ApplicationView> {
  return api.post<ApplicationView>('api/applications', body);
}

export function reopenApplication(api: ActorApi, id: number, ingameName: string | null): Promise<ApplicationView> {
  return api.post<ApplicationView>(`api/applications/${id}/reopen`, { ingame_name: ingameName });
}

export type Decision = 'accept' | 'trial' | 'decline';

/** Accept (optionally on trial) or decline. The backend requires `applications.manage`. */
export function decideApplication(api: ActorApi, id: number, decision: Decision): Promise<ApplicationView> {
  return api.post<ApplicationView>(
    `api/applications/${id}/${decision === 'decline' ? 'decline' : 'accept'}`,
    decision === 'trial' ? { as_trial: true } : {},
  );
}

/** Closes an application: its applicant, or a member with `applications.manage`. */
export function closeApplication(api: ActorApi, id: number): Promise<ApplicationView> {
  return api.post<ApplicationView>(`api/applications/${id}/close`, {});
}

// ── Tickets ─────────────────────────────────────────────────────────────────

export function activeTicket(api: ActorApi): Promise<TicketView | null> {
  return api.get<TicketView | null>('api/tickets/active');
}

export function createTicket(api: ActorApi, body: { thread_id: string; username: string }): Promise<TicketView> {
  return api.post<TicketView>('api/tickets', body);
}

/** Closes a ticket: its author, or a member with `applications.manage`. */
export function closeTicket(api: ActorApi, id: number): Promise<TicketView> {
  return api.post<TicketView>(`api/tickets/${id}/close`, {});
}

// ── On a member's behalf (staff) ────────────────────────────────────────────

/** A member's open application; the backend requires `applications.manage`. */
export function activeApplicationOf(api: ActorApi, discordId: string): Promise<ApplicationView | null> {
  return api.get<ApplicationView | null>(`api/applications/members/${discordId}/active`);
}

/** Opens an application for a member, also while applications are closed (`applications.manage`). */
export function createApplicationFor(
  api: ActorApi,
  discordId: string,
  body: { channel_id: string; username: string; ingame_name: string | null },
): Promise<ApplicationView> {
  return api.post<ApplicationView>(`api/applications/members/${discordId}`, body);
}

export function activeTicketOf(api: ActorApi, discordId: string): Promise<TicketView | null> {
  return api.get<TicketView | null>(`api/tickets/members/${discordId}/active`);
}

export function createTicketFor(api: ActorApi, discordId: string, body: { thread_id: string; username: string }): Promise<TicketView> {
  return api.post<TicketView>(`api/tickets/members/${discordId}`, body);
}

// ── Trials ──────────────────────────────────────────────────────────────────

export function listTrials(api: ActorApi, status: 'active' | 'ended' | 'all' = 'active'): Promise<TrialView[]> {
  return api.get<TrialView[]>('api/trials', { status });
}

export function getTrial(api: ActorApi, id: number): Promise<TrialView> {
  return api.get<TrialView>(`api/trials/${id}`);
}

export type TrialDecision = 'keep' | 'remove';

/** Keep or do not keep the member; the backend takes the Discord roles away when it can. */
export function decideTrial(api: ActorApi, id: number, decision: TrialDecision): Promise<TrialDecisionView> {
  return decision === 'keep'
    ? api.post<TrialDecisionView>(`api/trials/${id}/keep`, {})
    : api.post<TrialDecisionView>(`api/trials/${id}/remove`, {});
}

export function extendTrial(api: ActorApi, id: number, days: number): Promise<TrialDecisionView> {
  return api.post<TrialDecisionView>(`api/trials/${id}/extend`, { days });
}

// ── Albion link ─────────────────────────────────────────────────────────────

/** What linking the applicant's character managed to do. */
export type LinkOutcome = 'linked' | 'already-linked' | 'not-found' | 'ambiguous' | 'failed';

/** Lower-cases and strips diacritics so `Gálvdon` and `galvdon` are the same name. */
export function foldName(value: string): string {
  return value.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
}

/**
 * The search hit whose name equals `name` (case- and diacritic-insensitive). Albion names are not
 * unique, so namesakes are resolved only when exactly one of them is in the configured guild
 * (`in_guild`); otherwise `'ambiguous'` and nothing is linked.
 */
export function pickExactPlayer<T extends { name: string; in_guild?: boolean }>(
  players: readonly T[],
  name: string,
): T | 'ambiguous' | null {
  const wanted = foldName(name.trim());
  const exact = players.filter((candidate) => foldName(candidate.name) === wanted);
  if (exact.length === 0) return null;
  if (exact.length === 1) return exact[0];
  const inGuild = exact.filter((candidate) => candidate.in_guild === true);
  return inGuild.length === 1 ? inGuild[0] : 'ambiguous';
}

/**
 * Links the applicant's character as the applicant. `POST /albion/link` applies the link at once
 * (nickname and guild role included), so this only finds the player id for the name. Never
 * throws: the application goes on whatever happens here, and the thread says what it was.
 */
export async function linkCharacter(api: ActorApi, ingameName: string): Promise<LinkOutcome> {
  let player: { id: string; name: string } | null;
  try {
    const results = await api.get<AlbionSearchResult>('api/albion/search', { q: ingameName });
    const picked = pickExactPlayer(results.players ?? [], ingameName);
    if (picked === 'ambiguous') return 'ambiguous';
    player = picked;
  } catch {
    return 'failed';
  }
  if (!player) return 'not-found';
  try {
    const status = await api.post<AlbionLinkStatus>('api/albion/link', {
      albion_player_id: player.id,
      albion_player_name: player.name,
    });
    return status.linked === true ? 'linked' : 'failed';
  } catch (error) {
    // 409 also means "this character belongs to someone else"; only "your account is already
    // linked" is the normal case of a returning member.
    const own = error instanceof ApiError && error.status === 409 && /your discord account/i.test(error.message);
    return own ? 'already-linked' : 'failed';
  }
}
