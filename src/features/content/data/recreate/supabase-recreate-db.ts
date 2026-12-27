import type { Json } from "@/shared/supabase/database.types";
import { NO_MULTIPLIER, WINDOW_DAYS, scorePosts } from "@/features/content/engine/baseline";
import { normalizePosts } from "@/features/content/engine/normalize";
import { postFigures, type Figure } from "@/features/content/engine/post-figures";
import type { RecreateOption } from "@/features/content/engine/recreate";
import { winnerInsights } from "@/features/content/engine/winners";
import { queries, toJson, type Client } from "../db";
import { DAY } from "../job";
import { loadPostsForMath } from "../metrics/performance";
import { hookOf, loadFocus, loadRecentHooks } from "../shared-reads";
import { loadTopics } from "../topics";
import type { RecreateDb, RecreationRow } from "./recreate";
import { fromJson } from "@/shared/guards";

const COLUMNS = "id, source_post_id, mode, status, options, error, idea_id, created_at";

const toRow = (r: Omit<RecreationRow, "options"> & { options: Json }): RecreationRow => ({ ...r, options: fromJson<RecreateOption[] | null>(r.options) ?? [] });

const figureLine = (f: Figure) => `${f.label}: ${f.value}${f.versus ? ` ${f.versus}` : ""}${f.direction ? ` (${f.direction})` : ""}`;

/** Every query filters by the owner: the background job runs with the admin client, which bypasses RLS. */
export function supabaseRecreateDb(client: Client, userId: string): RecreateDb {
  const q = queries("recreate");
  const rec = () => client.from("content_recreations");
  return {
    expireStale: (postId, before) =>
      q.run("expire", rec().update({ status: "failed", error: "Timed out" }).eq("user_id", userId).eq("source_post_id", postId).eq("status", "pending").lt("created_at", before)),

    countSince: (since) => q.count("count", rec().select("id", { count: "exact", head: true }).eq("user_id", userId).gte("created_at", since)),

    async live(postId, mode) {
      const row = await q.first("live", rec().select(COLUMNS).eq("user_id", userId).eq("source_post_id", postId).eq("mode", mode).in("status", ["pending", "ready"]).limit(1));
      return row && toRow(row);
    },

    insertPending: (postId, mode) => q.insertUnlessTaken("insert", rec().insert({ user_id: userId, source_post_id: postId, mode }).select("id")),

    async get(id) {
      const row = await q.first("get", rec().select(COLUMNS).eq("id", id).eq("user_id", userId).limit(1));
      return row && toRow(row);
    },

    finish: (id, patch) =>
      q.run("finish", rec().update(patch.status === "ready" ? { ...patch, options: toJson(patch.options) } : patch).eq("id", id).eq("user_id", userId).eq("status", "pending")),

    async claim(id, index) {
      const row = await q.first("claim", rec().update({ status: "picked", picked_index: index }).eq("id", id).eq("user_id", userId).eq("status", "ready").select(COLUMNS));
      return row && toRow(row);
    },

    unclaim: (id) => q.run("unclaim", rec().update({ status: "ready", picked_index: null }).eq("id", id).eq("user_id", userId).eq("status", "picked")),
    linkIdea: (id, ideaId) => q.run("link", rec().update({ idea_id: ideaId }).eq("id", id).eq("user_id", userId)),
    topics: () => loadTopics(client, userId),
    focus: (day) => loadFocus(client, userId, day),

    insertIdea: ({ gate, topic, outline, chain_key: _notAColumn, ...idea }) =>
      q.insertedId(
        "idea",
        client
          .from("content_ideas")
          .insert({ user_id: userId, ...idea, outline: toJson(outline), status: "inbox", ...(gate && { gate: toJson(gate) }), ...(topic && { topic }) })
          .select("id")
      ),

    discard: (id) => q.changed("discard", rec().update({ status: "discarded" }).eq("id", id).eq("user_id", userId).in("status", ["ready", "failed"]).select("id")),

    sourceBasics: (postId) => q.first("source", client.from("content_posts").select("id, hook_type, pillar, tagged_at").eq("id", postId).eq("user_id", userId).limit(1)),

    async sourceContext(postId, now) {
      const posts = await loadPostsForMath(client, userId);
      const post = posts.find((p) => p.id === postId);
      if (!post) return null;

      const normalized = normalizePosts(posts, now).find((p) => p.id === postId);
      const scores = new Map(scorePosts(posts, now).scores.map((s) => [s.id, s]));
      const figures = normalized ? postFigures(normalized, scores.get(postId)?.multiplier ?? NO_MULTIPLIER).map(figureLine) : [];
      const insights = winnerInsights(post, posts, scores, new Date(now.getTime() - WINDOW_DAYS * DAY));
      const byId = new Map(posts.map((p) => [p.id, p]));

      return {
        post: { id: post.id, hook_type: post.hook_type, pillar: post.pillar, tagged_at: post.tagged_at },
        source: { ...post, figures },
        insights,
        winnerHooks: insights.state === "ok" ? insights.winnerIds.flatMap((id) => byId.get(id) ?? []).map(hookOf).filter(Boolean) : [],
        recentHooks: await loadRecentHooks(client, userId, "recreate", posts, now),
      };
    },
  };
}
