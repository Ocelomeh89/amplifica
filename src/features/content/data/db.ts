import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/shared/supabase/database.types";

export type Client = SupabaseClient<Database>;

type Failure = { message: string; code?: string } | null;
type Reply<T> = PromiseLike<{ data: T; error: Failure; count?: number | null }>;
type Rows<T> = Reply<T[] | null>;

const DUPLICATE_KEY = "23505";

/** Runs queries and throws `<scope> <what>: <message>` when one fails, so no caller reads `error`. */
export function queries(scope: string) {
  const settle = async <T>(what: string, query: Reply<T>) => {
    const reply = await query;
    if (reply.error) throw new Error(`${scope} ${what}: ${reply.error.message}`);
    return reply;
  };
  const rows = async <T>(what: string, query: Rows<T>): Promise<T[]> => (await settle(what, query)).data ?? [];
  const first = async <T>(what: string, query: Rows<T>): Promise<T | null> => (await rows(what, query))[0] ?? null;
  const insertedId = async (what: string, query: Rows<{ id: string }>): Promise<string> => {
    const row = await first(what, query);
    if (!row) throw new Error(`${scope} ${what}: no row written`);
    return row.id;
  };

  return {
    rows,
    first,
    async run(what: string, query: Reply<unknown>): Promise<void> {
      await settle(what, query);
    },
    /** A conditional write that selects what it touched: false when no row matched. */
    changed: async (what: string, query: Rows<unknown>): Promise<boolean> => (await rows(what, query)).length > 0,
    count: async (what: string, query: Reply<unknown>): Promise<number> => (await settle(what, query)).count ?? 0,
    insertedId,
    /** Null when a unique index already holds the row. */
    async insertUnlessTaken(what: string, query: Rows<{ id: string }>): Promise<string | null> {
      const reply = await query;
      return reply.error?.code === DUPLICATE_KEY ? null : insertedId(what, Promise.resolve(reply));
    },
  };
}

// The one place a jsonb column changes type. The app is the only writer of these columns and checks the
// value with zod before it is written, so the shape is trusted when it is read back.
export const fromJson = <T>(value: Json): T => value as T;
export const toJson = (value: unknown): Json => value as Json;
