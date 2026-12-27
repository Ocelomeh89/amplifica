"use server";

import { revalidatePath } from "next/cache";
import { requireContentOwner } from "@/features/content/data/owner";
import { correctTags } from "@/features/content/data/tags/tags";
import { supabaseTagsDb } from "@/features/content/data/tags/supabase-tags-db";
import { readTagForm } from "@/features/content/data/tags/tag-form";
import { loadTopics } from "@/features/content/data/topics";
import { messageOf } from "@/shared/guards";

// Miguel's correction of a post's tags. Owner gate first, then the same
// correctTags the tests cover; every corrected tag is locked.
export async function saveTagCorrection(formData: FormData): Promise<{ error: string | null }> {
  const { supabase, user } = await requireContentOwner();
  let topics;
  try {
    topics = await loadTopics(supabase, user.id);
  } catch (e) {
    return { error: messageOf(e) };
  }
  const read = readTagForm(formData, topics);
  if ("error" in read) return { error: read.error };
  try {
    const r = await correctTags(supabaseTagsDb(supabase, user.id), read.id, read.patch);
    if (r.error) return r;
  } catch (e) {
    return { error: messageOf(e) };
  }
  revalidatePath("/content/performance");
  revalidatePath("/content/performance/[postId]", "page");
  return { error: null };
}
