import { queries, toJson, type Client } from "../db";
import { supabaseAccountStatsDb } from "../metrics/account-stats";
import { loadPostsForMath } from "../metrics/performance";
import { loadTopics } from "../topics";
import type { ReviewDb } from "./review";
import { loadExtraOutcomes } from "./review-sections";
import { supabaseFocusDb } from "./supabase-focus-db";

/** The review's reads and its one write. Every query filters by the owner: the route uses the admin client. */
export function supabaseReviewDb(client: Client, userId: string): ReviewDb {
  const q = queries("review");
  const reviews = () => client.from("content_reviews");
  return {
    posts: (before) => loadPostsForMath(client, userId, { before }),
    followers: (from, to) => supabaseAccountStatsDb(client, userId).between(from, to),
    // An idea checked in the week was updated at or after the check, so updated_at is a safe superset; the pure function filters by checked_at.
    gateIdeas: (from) =>
      q.rows(
        "gate ideas",
        client.from("content_ideas").select("id, title, format, status, gate").eq("user_id", userId).not("gate", "is", null).gte("updated_at", from.toISOString()).limit(1000)
      ),
    topics: () => loadTopics(client, userId),
    extra: (windowStart) => loadExtraOutcomes(userId, windowStart),
    focus: supabaseFocusDb(client, userId),
    async newestWeek() {
      const newest = await q.first("newest", reviews().select("week_start").eq("user_id", userId).order("week_start", { ascending: false }).limit(1));
      return newest?.week_start ?? null;
    },
    save: ({ double_down, stop, review, ...row }) =>
      q.run(
        "save",
        reviews().upsert({ user_id: userId, ...row, double_down: toJson(double_down), stop: toJson(stop), review: toJson(review) }, { onConflict: "user_id,week_start" })
      ),
  };
}
