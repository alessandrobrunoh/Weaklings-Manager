import type { EventDetailView, EventView } from '../../../core/models/api.models';

/**
 * Who calls an event. The caller gets Caller's Cut on the event's split; it defaults to the
 * creator and an officer can hand it to someone else from the edit dialog.
 */

/** Value of the "reset to creator" option; the API reads `caller_user_id: 0` the same way. */
export const RESET_CALLER = '0';

/** One member the caller select offers. */
export interface CallerCandidate {
  readonly userId: number;
  readonly username: string;
  readonly isCreator: boolean;
}

/** The caller's user id: the explicit one, else the creator. */
export function eventCallerId(event: Pick<EventView, 'caller_user_id' | 'created_by'>): number {
  return event.caller_user_id && event.caller_user_id > 0 ? event.caller_user_id : event.created_by;
}

/** The caller's name from the event itself, or `null` when they are neither creator nor signed up. */
export function eventCallerName(
  event: Pick<EventDetailView, 'caller_user_id' | 'created_by' | 'created_by_username' | 'participants'>,
): string | null {
  const id = eventCallerId(event);
  if (id === event.created_by) return event.created_by_username;
  return event.participants.find((participant) => participant.user_id === id)?.username ?? null;
}

/**
 * The creator first, then every signed-up member by name, each once. A caller who is no longer
 * signed up stays in the list (under `fallbackName`) so the select still shows the current value.
 */
export function callerCandidates(
  event: Pick<EventDetailView, 'caller_user_id' | 'created_by' | 'created_by_username' | 'participants'>,
  fallbackName: (userId: number) => string,
  locale?: string,
): CallerCandidate[] {
  const seen = new Set<number>([event.created_by]);
  const others: CallerCandidate[] = [];
  for (const participant of event.participants) {
    if (seen.has(participant.user_id)) continue;
    seen.add(participant.user_id);
    others.push({ userId: participant.user_id, username: participant.username, isCreator: false });
  }
  const current = eventCallerId(event);
  if (!seen.has(current)) {
    others.push({ userId: current, username: fallbackName(current), isCreator: false });
  }
  others.sort((a, b) => a.username.localeCompare(b.username, locale));
  return [{ userId: event.created_by, username: event.created_by_username, isCreator: true }, ...others];
}

/**
 * The `caller_user_id` to send for a select value, or `undefined` when nothing changes.
 * The reset option sends `0` only when the caller is not already the creator.
 */
export function callerPatch(
  draft: string,
  event: Pick<EventView, 'caller_user_id' | 'created_by'>,
): number | undefined {
  const current = eventCallerId(event);
  if (draft === RESET_CALLER || draft === '') {
    return current === event.created_by ? undefined : 0;
  }
  const next = Number(draft);
  if (!Number.isInteger(next) || next <= 0 || next === current) return undefined;
  return next;
}
