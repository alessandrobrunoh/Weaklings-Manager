import type { BuildRole, BuildSummary, CompBuildEntry } from '../../core/models/api.models';

/** Albion ZvZ party cap — same chunk size as the event roster. */
export const COMP_PARTY_SIZE = 20;

export interface CompPartySeat {
  readonly seatNumber: number;
  readonly globalIndex: number;
  readonly buildId: number;
  readonly build: BuildSummary;
  readonly role: BuildRole;
}

export interface CompPartyView {
  readonly partyNumber: number;
  readonly seats: readonly CompPartySeat[];
}

const ROLE_PRIORITY: Record<BuildRole, number> = {
  tank: 0,
  healer: 1,
  support: 2,
  brawler: 3,
  dps: 4,
  battle_mount: 5,
};

/**
 * Expands each build's quantity into seats, sorts by role, then chunks into
 * parties of {@link COMP_PARTY_SIZE}. The last party may be smaller.
 */
export function simulateCompParties(
  builds: readonly CompBuildEntry[],
  partySize = COMP_PARTY_SIZE,
): CompPartyView[] {
  const allSeats: { buildId: number; build: BuildSummary; role: BuildRole }[] = [];
  for (const entry of builds) {
    for (let i = 0; i < entry.quantity; i++) {
      allSeats.push({
        buildId: entry.build_id,
        build: entry.build,
        role: entry.build.role,
      });
    }
  }

  if (allSeats.length === 0) {
    return [];
  }

  allSeats.sort((a, b) => (ROLE_PRIORITY[a.role] ?? 99) - (ROLE_PRIORITY[b.role] ?? 99));

  const totalParties = Math.ceil(allSeats.length / partySize);
  const parties: CompPartyView[] = [];

  for (let p = 0; p < totalParties; p++) {
    const start = p * partySize;
    const chunk = allSeats.slice(start, start + partySize);
    parties.push({
      partyNumber: p + 1,
      seats: chunk.map((seat, idx) => ({
        seatNumber: idx + 1,
        globalIndex: start + idx + 1,
        buildId: seat.buildId,
        build: seat.build,
        role: seat.role,
      })),
    });
  }

  return parties;
}

/** Consecutive seats of one build in a party, collapsed into a single line. */
export interface CompPartyBuildGroup {
  readonly buildId: number;
  readonly build: BuildSummary;
  readonly role: BuildRole;
  readonly count: number;
}

/** How many seats of one role a party holds. */
export interface CompPartyRoleCount {
  readonly role: BuildRole;
  readonly count: number;
}

/**
 * Collapses a party's seats into one entry per build (`Great Hammer x3` rather than three rows).
 *
 * Seats are already sorted by role, so a build's seats sit together; grouping is by build id so the
 * order of first appearance is kept.
 */
export function groupPartySeats(party: CompPartyView): CompPartyBuildGroup[] {
  const groups = new Map<number, { buildId: number; build: BuildSummary; role: BuildRole; count: number }>();
  for (const seat of party.seats) {
    const existing = groups.get(seat.buildId);
    if (existing) {
      existing.count += 1;
    } else {
      groups.set(seat.buildId, { buildId: seat.buildId, build: seat.build, role: seat.role, count: 1 });
    }
  }
  return [...groups.values()];
}

/** Seats of one role, for the role sections of the composition editor. */
export interface CompRoleSeats {
  readonly role: BuildRole;
  readonly seats: readonly CompPartySeat[];
}

/**
 * Groups seats into role sections in role-priority order.
 *
 * `always` lists roles that get a section even when they have no seat (the editor offers an
 * "Add a Tank build" tile in each of them); other roles appear only when seated.
 */
export function seatsByRole(
  seats: readonly CompPartySeat[],
  always: readonly BuildRole[] = [],
): CompRoleSeats[] {
  const byRole = new Map<BuildRole, CompPartySeat[]>();
  for (const seat of seats) {
    const list = byRole.get(seat.role) ?? [];
    list.push(seat);
    byRole.set(seat.role, list);
  }
  const roles = new Set<BuildRole>([...always, ...byRole.keys()]);
  return [...roles]
    .sort((a, b) => (ROLE_PRIORITY[a] ?? 99) - (ROLE_PRIORITY[b] ?? 99))
    .map((role) => ({ role, seats: byRole.get(role) ?? [] }));
}

/**
 * The composition's builds with quantities not saved yet applied, so seats and parties follow a
 * stepper at once. A pending quantity of zero or less drops the build.
 */
export function withPendingQuantities(
  builds: readonly CompBuildEntry[],
  pending: ReadonlyMap<number, number>,
): CompBuildEntry[] {
  return builds
    .map((entry) => {
      const quantity = pending.get(entry.build_id);
      return quantity === undefined ? entry : { ...entry, quantity };
    })
    .filter((entry) => entry.quantity > 0);
}

/** The role mix of a party in role-priority order, e.g. tank 4, healer 5, dps 11. */
export function partyRoleMix(party: CompPartyView): CompPartyRoleCount[] {
  const counts = new Map<BuildRole, number>();
  for (const seat of party.seats) {
    counts.set(seat.role, (counts.get(seat.role) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([role, count]) => ({ role, count }))
    .sort((a, b) => (ROLE_PRIORITY[a.role] ?? 99) - (ROLE_PRIORITY[b.role] ?? 99));
}
