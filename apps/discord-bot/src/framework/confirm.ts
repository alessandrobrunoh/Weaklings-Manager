import { randomBytes } from 'node:crypto';
import { CUSTOM_ID_VERSION } from './custom-id.js';

/** How long a destructive confirmation stays valid. */
export const CONFIRM_TTL_MS = 60_000;

const CONFIRM_ID = 'fw:confirm';
const CANCEL_ID = 'fw:cancel';

/** A confirmed action: re-runs access and then the handler, answering on the confirm button. */
export type ConfirmReplay = (button: import('discord.js').ButtonInteraction) => Promise<void>;

interface Pending {
  userId: string;
  expiresAt: number;
  replay: ConfirmReplay;
}

/**
 * Pending destructive confirmations, in memory. A restart forgets them, which only means the
 * member sees "the confirmation expired" and runs the command again.
 */
export class PendingConfirmations {
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly ttlMs = CONFIRM_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  /** Stores an action for `userId` and returns the custom ids of its two buttons. */
  add(userId: string, replay: ConfirmReplay): { confirmId: string; cancelId: string } {
    this.sweep();
    const token = randomBytes(8).toString('hex');
    this.pending.set(token, { userId, expiresAt: this.now() + this.ttlMs, replay });
    return {
      confirmId: `${CUSTOM_ID_VERSION}:${CONFIRM_ID}:${token}`,
      cancelId: `${CUSTOM_ID_VERSION}:${CANCEL_ID}:${token}`,
    };
  }

  /**
   * Takes the action behind a confirm/cancel custom id. `expired` when it is unknown, timed out
   * or belongs to someone else (a confirmation is the clicker's own).
   */
  take(customId: string, userId: string): { kind: 'confirm' | 'cancel'; replay: ConfirmReplay } | { kind: 'expired' } | null {
    const match = /^v1:fw:(confirm|cancel):([0-9a-f]{16})$/.exec(customId);
    if (!match) return null;
    const [, kind, token] = match;
    const entry = this.pending.get(token);
    if (!entry || entry.userId !== userId || entry.expiresAt <= this.now()) {
      if (entry && entry.userId === userId) this.pending.delete(token);
      return { kind: 'expired' };
    }
    this.pending.delete(token);
    return { kind: kind as 'confirm' | 'cancel', replay: entry.replay };
  }

  private sweep(): void {
    const now = this.now();
    for (const [token, entry] of this.pending) {
      if (entry.expiresAt <= now) this.pending.delete(token);
    }
  }

  get size(): number {
    return this.pending.size;
  }
}

/** True for the framework's own confirm/cancel button ids. */
export function isConfirmCustomId(customId: string): boolean {
  return customId.startsWith(`${CUSTOM_ID_VERSION}:fw:`);
}
