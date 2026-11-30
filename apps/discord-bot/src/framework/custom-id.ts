/**
 * Typed custom ids for framework components: `v1:{ns}:{action}[:{param}…]`, at most 100
 * characters. The `v1:` prefix tells them apart from the legacy ids (`event:join:42`), which
 * keep going to the old handlers, and lets a future format change keep old messages working.
 */

export const CUSTOM_ID_VERSION = 'v1';
export const CUSTOM_ID_MAX = 100;

/** Encodes and decodes one parameter. `decode` returns `undefined` for a malformed value. */
export interface ParamCodec<T> {
  encode(value: T): string;
  decode(raw: string): T | undefined;
  /** A valid raw value, used by the generated permission tests. */
  readonly sample: string;
}

export type ParamSchema = Readonly<Record<string, ParamCodec<unknown>>>;

/** The decoded params of a schema. */
export type Params<S extends ParamSchema> = { [K in keyof S]: S[K] extends ParamCodec<infer T> ? T : never };

/** An integer (negative allowed). */
export function int(): ParamCodec<number> {
  return {
    encode: (value) => {
      if (!Number.isSafeInteger(value)) throw new RangeError(`not an integer: ${value}`);
      return String(value);
    },
    decode: (raw) => (/^-?\d{1,16}$/.test(raw) ? Number(raw) : undefined),
    sample: '1',
  };
}

/** A Discord snowflake. */
export function snowflake(): ParamCodec<string> {
  return {
    encode: (value) => {
      if (!/^\d{1,20}$/.test(value)) throw new RangeError(`not a snowflake: ${value}`);
      return value;
    },
    decode: (raw) => (/^\d{1,20}$/.test(raw) ? raw : undefined),
    sample: '100000000000000001',
  };
}

/** A boolean, `1` or `0`. */
export function bool(): ParamCodec<boolean> {
  return {
    encode: (value) => (value ? '1' : '0'),
    decode: (raw) => (raw === '1' ? true : raw === '0' ? false : undefined),
    sample: '1',
  };
}

/** One of a fixed set of short words. */
export function oneOf<const T extends string>(values: readonly T[]): ParamCodec<T> {
  return {
    encode: (value) => {
      if (!values.includes(value)) throw new RangeError(`not one of ${values.join('|')}: ${value}`);
      return value;
    },
    decode: (raw) => (values.includes(raw as T) ? (raw as T) : undefined),
    sample: values[0],
  };
}

/** A short string; `%` and `:` are escaped. Prefer ids: the whole custom id stays ≤ 100. */
export function str(): ParamCodec<string> {
  return {
    encode: (value) => value.replace(/%/g, '%25').replace(/:/g, '%3A'),
    decode: (raw) => {
      try {
        return decodeURIComponent(raw);
      } catch {
        return undefined;
      }
    },
    sample: 'x',
  };
}

const ID_PATTERN = /^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/;

/** Checks a component id such as `warn:revoke`. */
export function assertComponentId(id: string): void {
  if (!ID_PATTERN.test(id)) {
    throw new Error(`component id must look like "ns:action" (lowercase), got "${id}"`);
  }
}

export function encodeCustomId<S extends ParamSchema>(id: string, schema: S, params: Params<S>): string {
  const parts = [CUSTOM_ID_VERSION, id];
  for (const [name, codec] of Object.entries(schema)) {
    parts.push(codec.encode((params as Record<string, unknown>)[name]));
  }
  const customId = parts.join(':');
  if (customId.length > CUSTOM_ID_MAX) {
    throw new RangeError(`custom id longer than ${CUSTOM_ID_MAX} characters: ${customId}`);
  }
  return customId;
}

/** `{ id: 'warn:revoke', raw: ['57'] }` for a framework custom id, `null` for any other id. */
export function splitCustomId(customId: string): { id: string; raw: string[] } | null {
  const parts = customId.split(':');
  if (parts[0] !== CUSTOM_ID_VERSION || parts.length < 3) return null;
  return { id: `${parts[1]}:${parts[2]}`, raw: parts.slice(3) };
}

export function decodeParams<S extends ParamSchema>(schema: S, raw: readonly string[]): Params<S> | undefined {
  const names = Object.keys(schema);
  if (raw.length !== names.length) return undefined;
  const out: Record<string, unknown> = {};
  for (const [index, name] of names.entries()) {
    const value = schema[name].decode(raw[index]);
    if (value === undefined) return undefined;
    out[name] = value;
  }
  return out as Params<S>;
}

/** True for an id this framework owns (it may still be unknown to this build). */
export function isFrameworkCustomId(customId: string): boolean {
  return customId.startsWith(`${CUSTOM_ID_VERSION}:`);
}
