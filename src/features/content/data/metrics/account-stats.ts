import "server-only";
import { createAdminClient } from "@/shared/supabase/admin";
import { chicagoIsoDate } from "@/features/content/engine/best-times";
import { queries, type Client } from "../db";
import type { FollowerReading } from "../pulls/instagram";
import { messageOf } from "@/shared/guards";

// The account's follower count, one reading a day, stored by the metrics cron. Instagram reports no follows
// per Reel, so the weekly review's follows tile is the change between two of these readings.

export interface AccountStatsDb {
  upsert(row: { platform: "instagram"; account: string; day: string; followers: number }): Promise<void>;
  latest(): Promise<{ followers: number; day: string } | null>;
  /** Readings of the newest account in the range only: a switch of accounts is not a gain in followers. */
  between(from: string, to: string): Promise<{ day: string; followers: number }[]>;
}

/** Stores today's reading under the Chicago day. Never throws; a failed or empty pull stores nothing. */
export async function storeFollowers(
  db: AccountStatsDb,
  pull: () => Promise<FollowerReading | null>,
  now: Date
): Promise<{ followers: number | null; error: string | null }> {
  try {
    const reading = await pull();
    if (reading == null) return { followers: null, error: null };
    await db.upsert({ platform: "instagram", day: chicagoIsoDate(now), ...reading });
    return { followers: reading.followers, error: null };
  } catch (e) {
    return { followers: null, error: messageOf(e) };
  }
}

export function supabaseAccountStatsDb(client: Client, userId: string): AccountStatsDb {
  const q = queries("account stats");
  const table = () => client.from("content_account_stats");
  const readings = () => table().select("day, followers, account").eq("user_id", userId).eq("platform", "instagram");
  return {
    upsert: (row) => q.run("upsert", table().upsert({ user_id: userId, ...row }, { onConflict: "user_id,platform,day" })),
    latest: () => q.first("latest", readings().order("day", { ascending: false }).limit(1)),
    async between(from, to) {
      const rows = await q.rows("between", readings().gte("day", from).lte("day", to).order("day"));
      const current = rows[rows.length - 1]?.account;
      return rows.filter((r) => r.account === current);
    },
  };
}

/** The newest stored reading, or null. Slice C sizes its candidates from this. */
export async function loadFollowerCount(userId: string): Promise<{ followers: number; day: string } | null> {
  return supabaseAccountStatsDb(createAdminClient(), userId).latest();
}
