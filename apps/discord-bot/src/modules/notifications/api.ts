import type { components } from '../../api/gen.js';
import type { ActorApi } from '../../framework/index.js';

export type BroadcastRequest = components['schemas']['BroadcastRequest'];
export type BroadcastResult = components['schemas']['BroadcastResult'];

/** Limits the backend enforces after trimming. */
export const TITLE_MAX = 120;
export const BODY_MAX = 2000;

/** Puts one notification in every member's website inbox. */
export function broadcast(api: ActorApi, body: BroadcastRequest): Promise<BroadcastResult> {
  return api.post<BroadcastResult>('api/notifications/broadcast', body);
}
