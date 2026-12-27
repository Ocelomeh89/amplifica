// Type guards and typed record builders, so no caller needs `as`.

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** One field of a value whose shape is not known; undefined when it is not an object. */
export const fieldOf = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);

/** True when the value is one of a fixed list, narrowed to that list's type. */
export const isOneOf = <T extends string | number>(list: readonly T[], value: unknown): value is T => list.some((item) => item === value);

/** A record with one entry per key. TypeScript can't see that `Object.fromEntries` covers every key. */
export const mapKeys = <K extends string, V>(keys: readonly K[], valueOf: (key: K) => V): Record<K, V> =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- every key was just written
  Object.fromEntries(keys.map((key) => [key, valueOf(key)])) as Record<K, V>;

/** `Object.keys` with the record's own key type. Only for records built in the code, never for outside data. */
export const keysOf = <K extends string>(record: Readonly<Partial<Record<K, unknown>>>): K[] =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the record has no keys beyond its type
  Object.keys(record) as K[];

/**
 * The one unchecked conversion: a jsonb column this app wrote after checking it with zod, or the reply of an API
 * whose shape was recorded. Anything a person or a model can write goes through a zod schema instead.
 */
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion, @typescript-eslint/no-unnecessary-type-parameters -- see above
export const fromJson = <T>(value: unknown): T => value as T;

/** What a caught value says, in words fit to show or store. */
export const messageOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : "Something went wrong.");
