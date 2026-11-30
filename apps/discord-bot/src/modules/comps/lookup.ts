/** The fields of a build the lookup reads. */
export interface BuildKey {
  name: string;
  category_name?: string | null;
  created_by_username: string;
}

/** The fields of a comp the lookup reads. */
export interface CompKey {
  name: string;
  category_name?: string | null;
}

function joinKey(parts: ReadonlyArray<string | null | undefined>): string {
  return parts.filter((part): part is string => Boolean(part?.trim())).join(' ');
}

/** The public build key, `Name Category Creator`: spaces, never hyphens. */
export function buildDisplayName(build: BuildKey): string {
  return joinKey([build.name, build.category_name, build.created_by_username]);
}

/** The public comp key, `Name Category`. */
export function compDisplayName(comp: CompKey): string {
  return joinKey([comp.name, comp.category_name]);
}

export function normalize(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

/**
 * The full public key first; the bare name as a fallback, which keeps the command convenient
 * while still asking for the full key when variants share a name.
 */
function findMatches<T extends { name: string }>(items: readonly T[], query: string, key: (item: T) => string): T[] {
  const wanted = normalize(query);
  const byKey = items.filter((item) => normalize(key(item)) === wanted);
  if (byKey.length > 0) return byKey;
  return items.filter((item) => normalize(item.name) === wanted);
}

export function findBuildMatches<T extends BuildKey>(builds: readonly T[], query: string): T[] {
  return findMatches(builds, query, buildDisplayName);
}

export function findCompMatches<T extends CompKey>(comps: readonly T[], query: string): T[] {
  return findMatches(comps, query, compDisplayName);
}

/** `#123`, the value an autocomplete choice submits, as an id; `null` for typed text. */
export function pickedId(value: string): number | null {
  const match = /^#(\d{1,15})$/.exec(value.trim());
  return match ? Number(match[1]) : null;
}

/**
 * The word sent as the backend's `q` (a partial match on the name): the first word of what was
 * typed, so `Name Category Creator` still finds the build before the full key is compared here.
 */
export function searchWord(query: string): string | undefined {
  const [first] = query.trim().split(/\s+/);
  return first ? first : undefined;
}
