import type { ActorApi } from '../api/actor-api.js';
import type { MemberCapabilities } from './capabilities.js';

/** A stable permission key, e.g. `warns.issue` (see `backend/crates/identity/src/auth/permissions.rs`). */
export type Permission = string;

/** What an author check is asked about: the member, their client, and what they act on. */
export interface OwnerQuery<P> {
  readonly api: ActorApi;
  readonly caps: MemberCapabilities;
  /** Component params, or `undefined` for a command (read `options` instead). */
  readonly params: P;
  /** The slash command's options, `null` for a component. */
  readonly options: { getInteger(name: string, required?: boolean): number | null; getString(name: string, required?: boolean): string | null } | null;
}

/**
 * Who authored the row, as an author check finds out. Either the author's local user id (compared
 * with the member's) or a decision the backend already made (`management-authority`).
 *
 * A resolver reads only (GET) and treats a missing field as "not the author".
 */
export type OwnerAnswer =
  | { readonly ownerUserId: number | null; readonly ownerLabel?: string }
  | { readonly allowed: boolean; readonly ownerLabel?: string };

export type OwnerResolver<P> = (query: OwnerQuery<P>) => Promise<OwnerAnswer>;

export interface MemberRule {
  readonly kind: 'member';
}

export interface PermissionRule {
  readonly kind: 'permission';
  /** Any one of these is enough. */
  readonly anyOf: readonly Permission[];
}

export interface OwnerOrRule<P> {
  readonly kind: 'owner_or';
  /** Permissions that act on anyone's rows. */
  readonly anyOf: readonly Permission[];
  /** Permissions an author usually holds: only decides whether `/help` lists the command. */
  readonly ownerHint: readonly Permission[];
  readonly resolveOwner: OwnerResolver<P>;
}

/** The access rule of a command, subcommand or component. Evaluated before any side effect. */
export type AccessRule<P = undefined> = MemberRule | PermissionRule | OwnerOrRule<P>;

/** Any member who can see the module. */
export function member(): MemberRule {
  return { kind: 'member' };
}

/** A member holding any one of the permissions. */
export function perm(first: Permission, ...rest: Permission[]): PermissionRule {
  return { kind: 'permission', anyOf: [first, ...rest] };
}

/**
 * The row's author, or a member holding `anyOf`. `resolveOwner` runs only when the member lacks
 * `anyOf`, and only reads.
 *
 * @example
 * ownerOr('events.manage', async ({ api, options }) => {
 *   const id = options!.getInteger('id', true)!;
 *   const authority = await api.get<{ can_manage?: boolean }>(`api/events/${id}/management-authority`);
 *   return { allowed: authority.can_manage === true };
 * }, { ownerHint: ['events.create'] })
 */
export function ownerOr<P = undefined>(
  anyOf: Permission | readonly Permission[],
  resolveOwner: OwnerResolver<P>,
  options: { ownerHint?: readonly Permission[] } = {},
): OwnerOrRule<P> {
  return {
    kind: 'owner_or',
    anyOf: typeof anyOf === 'string' ? [anyOf] : [...anyOf],
    ownerHint: options.ownerHint ?? [],
    resolveOwner,
  };
}

/** Why a rule refused. */
export type AccessDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly rule: 'permission' | 'owner_or';
      /** The permissions that would have allowed it (any of). */
      readonly permissions: readonly Permission[];
      /** Who the author is, for `owner_or`, when the resolver knows. */
      readonly ownerLabel?: string;
    };

const ALLOWED: AccessDecision = { allowed: true };

/** Decides a rule for one member. Never writes: only `owner_or` may read through its resolver. */
export async function evaluate<P>(rule: AccessRule<P>, query: OwnerQuery<P>): Promise<AccessDecision> {
  switch (rule.kind) {
    case 'member':
      return ALLOWED;
    case 'permission':
      return query.caps.hasAny(rule.anyOf)
        ? ALLOWED
        : { allowed: false, rule: 'permission', permissions: rule.anyOf };
    case 'owner_or': {
      if (query.caps.hasAny(rule.anyOf)) return ALLOWED;
      const answer = await rule.resolveOwner(query);
      const allowed =
        'allowed' in answer
          ? answer.allowed === true
          : typeof answer.ownerUserId === 'number' && answer.ownerUserId === query.caps.userId;
      return allowed
        ? ALLOWED
        : { allowed: false, rule: 'owner_or', permissions: rule.anyOf, ownerLabel: answer.ownerLabel };
    }
  }
}

/**
 * Whether a member is offered the action at all (listed in `/help`, shown as a button): the
 * rule may hold. `owner_or` is offered to holders of `anyOf` and to plausible authors.
 */
export function offered<P>(rule: AccessRule<P>, caps: MemberCapabilities): boolean {
  switch (rule.kind) {
    case 'member':
      return true;
    case 'permission':
      return caps.hasAny(rule.anyOf);
    case 'owner_or':
      return rule.ownerHint.length === 0 || caps.hasAny([...rule.anyOf, ...rule.ownerHint]);
  }
}

/** Thrown by `ctx.require(...)` inside a handler; the router answers with the denied notice. */
export class AccessDeniedError extends Error {
  constructor(readonly decision: Extract<AccessDecision, { allowed: false }>) {
    super(`access denied: needs ${decision.permissions.join(' or ')}`);
    this.name = 'AccessDeniedError';
  }
}
