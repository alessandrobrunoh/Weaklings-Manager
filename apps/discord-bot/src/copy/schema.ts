import type { en } from './en/index.js';
import type { PluralKey, StringKey, Widen } from './types.js';

/** The shape every dictionary has: the English one with its strings widened. */
export type Copy = Widen<typeof en>;

/** A dot path to a plain string, e.g. `warn.issued.title`. */
export type CopyKey = StringKey<Copy>;

/** A dot path to a {@link Plural} entry, e.g. `help.hidden`. */
export type CopyPluralKey = PluralKey<Copy>;
