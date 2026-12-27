import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/shared/supabase/database.types";
import { WINDOW_DAYS, scorePosts } from "@/features/content/engine/baseline";
import { normalizePosts } from "@/features/content/engine/normalize";
import { postFigures, type Figure } from "@/features/content/engine/post-figures";
import { RECREATE_MODES, STALE_PENDING_MINUTES, type RecreateMode } from "@/features/content/engine/recreate";
import { winnerInsights, type WinnerInsights, type WinnerPost } from "@/features/content/engine/winners";
import { loadPostsForMath, type PostRowForView } from "../metrics/performance";
import { supabaseRecreateDb } from "./supabase-recreate-db";
import { loadTopics, type Topic } from "../topics";
import { DAY } from "../job";

export type PostDetail = {
  post: Omit<PostRowForView, "series">;
  figures: Figure[];
  insights: WinnerInsights;
  live: Record<RecreateMode, { id: string; status: "pending" | "ready" } | null>;
  recreations: { ideaId: string; hook: string; status: string; multiplier: number | null }[];
  sourceMultiplier: number | null;
  /** The owner's topic list, for the tag chips and the editor. */
  topics: Topic[];
  /** A Trial Reel test post: no figures, no winners block, no Recreate. */
  isTest: boolean;
};

export async function loadPostDetail(
  supabase: SupabaseClient<Database>,
  userId: string,
  postId: string,
  now: Date
): Promise<PostDetail | null> {
  // Test posts are loaded so their page opens, but only the normal posts are scored and compared.
  const all = await loadPostsForMath(supabase, userId, { includeTests: true });
  const found = all.find((p) => p.id === postId);
  if (!found) return null;
  const posts = all.filter((p) => !p.is_test);
  if (found.is_test) {
    const { series: _s, ...post } = found;
    void _s;
    return {
      post,
      figures: [],
      insights: { state: "untagged" },
      live: { "same-recipe": null, adjacent: null },
      recreations: [],
      sourceMultiplier: null,
      topics: await loadTopics(supabase, userId),
      isTest: true,
    };
  }

  const { scores } = scorePosts(posts, now);
  const scoreMap = new Map(scores.map((s) => [s.id, s]));
  const multiplier = scoreMap.get(postId)?.multiplier ?? { n_views: null, mode: "none" as const, day: null, thin: false };
  const normalized = normalizePosts(posts, now).find((p) => p.id === postId);
  const figures = normalized ? postFigures(normalized, multiplier) : [];
  const insights = winnerInsights(found as WinnerPost, posts as WinnerPost[], scoreMap, new Date(now.getTime() - WINDOW_DAYS * DAY));

  const recreateDb = supabaseRecreateDb(supabase, userId);
  const live = { "same-recipe": null, adjacent: null } as PostDetail["live"];
  for (const mode of RECREATE_MODES) {
    const row = await recreateDb.live(postId, mode);
    // A pending card past the stale limit is a dead job: show the button again. The next start expires it.
    const stale = row?.status === "pending" && new Date(row.created_at).getTime() < now.getTime() - STALE_PENDING_MINUTES * 60_000;
    if (row && !stale && (row.status === "pending" || row.status === "ready")) live[mode] = { id: row.id, status: row.status };
  }

  const { data: ideas, error } = await supabase
    .from("content_ideas")
    .select("id, hook, status, created_at")
    .eq("user_id", userId)
    .eq("source_post_id", postId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  const postedByIdea = new Map(posts.filter((p) => p.idea_id).map((p) => [p.idea_id as string, p.id]));
  const recreations = (ideas ?? []).map((i) => {
    const posted = postedByIdea.get(i.id);
    return {
      ideaId: i.id,
      hook: i.hook,
      status: i.status,
      multiplier: posted ? (scoreMap.get(posted)?.multiplier.n_views ?? null) : null,
    };
  });

  const { series: _series, ...post } = found;
  void _series;
  return { post, figures, insights, live, recreations, sourceMultiplier: multiplier.n_views, topics: await loadTopics(supabase, userId), isTest: false };
}
