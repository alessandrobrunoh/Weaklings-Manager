/** Languages the bot writes in. */
export type Locale = 'en' | 'it';

export const LOCALES: readonly Locale[] = ['en', 'it'];

/** A count-dependent string: `one` for 1, `other` for everything else. */
export interface Plural {
  readonly one: string;
  readonly other: string;
}

/** The shape of a dictionary with every literal string widened to `string`. */
export type Widen<T> = T extends string
  ? string
  : T extends Plural
    ? Plural
    : { readonly [K in keyof T]: Widen<T[K]> };

type Join<P extends string, K extends string> = P extends '' ? K : `${P}.${K}`;

/** Every dot path of `T` that ends at a plain string. */
export type StringKey<T, P extends string = ''> = {
  [K in keyof T & string]: T[K] extends string
    ? Join<P, K>
    : T[K] extends Plural
      ? never
      : StringKey<T[K], Join<P, K>>;
}[keyof T & string];

/** Every dot path of `T` that ends at a {@link Plural}. */
export type PluralKey<T, P extends string = ''> = {
  [K in keyof T & string]: T[K] extends string
    ? never
    : T[K] extends Plural
      ? Join<P, K>
      : PluralKey<T[K], Join<P, K>>;
}[keyof T & string];

/** Values interpolated into `{name}` placeholders. */
export type Vars = Readonly<Record<string, string | number>>;
