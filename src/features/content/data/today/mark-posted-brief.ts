import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/shared/supabase/database.types";
import { BRIEF_TAG_CONFIDENCE, JUDGE_DAY, tagsFromRecipe } from "@/features/content/engine/experiments";
import { DAY } from "../job";
import { fromJson } from "@/shared/guards";
import { type Platform } from "@/features/content/engine/types";

/**
 * When a brief's idea is marked posted: link the experiment to the post and set its
 * judgment date. An untagged Instagram post also gets the brief's recipe as its tags,
 * so the verdict never waits on the tagging routine. A post that already has tags keeps
 * them: what was posted beats what was planned.
 */
export async function linkBriefExperiment(
  supabase: SupabaseClient<Database>,
  userId: string,
  a: { ideaId: string; platform: Platform; externalId: string; now: Date }
): Promise<void> {
  const { data: exp } = await supabase
    .from("content_experiments")
    .select("id, recipe")
    .eq("user_id", userId)
    .eq("idea_id", a.ideaId)
    .eq("status", "open")
    .maybeSingle();
  if (!exp) return;

  const { data: post } = await supabase
    .from("content_posts")
    .select("id, posted_at, tagged_at, hook_used")
    .eq("user_id", userId)
    .eq("platform", a.platform)
    .eq("external_id", a.externalId)
    .maybeSingle();
  if (!post) return;

  const judgeAt = new Date(new Date(post.posted_at).getTime() + JUDGE_DAY * DAY).toISOString();
  const { error } = await supabase
    .from("content_experiments")
    .update({ post_id: post.id, status: "posted", judge_at: judgeAt })
    .eq("id", exp.id)
    .eq("user_id", userId);
  if (error) throw new Error(error.message);

  if (a.platform === "instagram" && post.tagged_at === null) {
    const base = tagsFromRecipe(fromJson<Record<string, string> | null>(exp.recipe) ?? {}, post.hook_used, a.now);
    // A post made from a brief is tagged here and never reaches the tagging routine, so it takes its idea's topic now.
    const { data: idea } = await supabase.from("content_ideas").select("topic").eq("id", a.ideaId).eq("user_id", userId).maybeSingle();
    const topic = idea?.topic ?? "";
    const tags = { ...base, topic, tag_confidence: topic ? { ...base.tag_confidence, topic: BRIEF_TAG_CONFIDENCE } : base.tag_confidence };
    const { error: tagError } = await supabase.from("content_posts").update(tags).eq("id", post.id).eq("user_id", userId);
    if (tagError) throw new Error(tagError.message);
  }
}
