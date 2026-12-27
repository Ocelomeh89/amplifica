"use server";

import { revalidateContent } from "@/features/content/data/action";
import type { Client } from "@/features/content/data/db";
import { anthropicIdeaGenerator } from "@/features/content/data/claude";
import { buildContext } from "@/features/content/data/context";
import { fetchPublicPage } from "@/features/content/data/found/fetch-page";
import { mineFound, queueFound, type FoundDeps, type FoundInput, type QueueDeps } from "@/features/content/data/found/found";
import { readFoundForm, readOptions } from "@/features/content/data/found/found-form";
import { supabaseContextDb, supabaseFoundDb, supabaseIngestDb } from "@/features/content/data/supabase-db";
import { deleteIdeaDrafts } from "@/features/content/data/drafts/supabase-drafts-db";
import { linkBriefExperiment } from "@/features/content/data/today/mark-posted-brief";
import { fetchVideoMeta } from "@/features/content/data/metrics/youtube-meta";
import { requireContentOwner } from "@/features/content/data/owner";
import { syncQueuedIdeasToClickUp } from "@/features/content/data/clickup";
import { supabaseTasteDb } from "@/features/content/data/taste/supabase-taste-db";
import { recordPassNote } from "@/features/content/data/taste/taste";
import { startProposalInBackground } from "@/features/content/data/taste/taste-run";
import { sweepInBackground } from "@/features/content/data/gate/gate-run";
import { str } from "@/shared/forms";
import { reviveFields } from "@/features/content/engine/unused";
import { nextRank, ranksAfterMove, visibleQueue } from "@/features/content/engine/queue";
import { externalIdFromUrl, platformFromUrl } from "@/features/content/engine/posts";
import { FORMATS, type Format } from "@/features/content/engine/types";
import { isOneOf } from "@/shared/guards";

// Every action: owner gate, a query scoped to the user, revalidate the whole
// /content tree. Writes carry .eq("user_id", user.id) on top of RLS.

// Ideas the brand gate holds (waiting for a check, or failed) take no Like, Pass or Mark posted.
const GATE_HELD = '("gating","gate_failed")';

type OwnedRow = { supabase: Client; userId: string; id: string };

/** The usual action: one write to the owner's row named by the form's `id`. Nothing happens without an id. */
async function changeRow(formData: FormData, write: (row: OwnedRow) => PromiseLike<{ error: { message: string } | null }>): Promise<void> {
  const { supabase, user } = await requireContentOwner();
  const id = str(formData, "id");
  if (!id) return;
  const { error } = await write({ supabase, userId: user.id, id });
  if (error) throw new Error(error.message);
  revalidateContent();
}

export async function likeIdea(formData: FormData) {
  const { supabase, user } = await requireContentOwner();
  const id = str(formData, "id");
  if (!id) return;

  const { data: idea } = await supabase
    .from("content_ideas")
    .select("id, format")
    .eq("id", id)
    .eq("user_id", user.id)
    .not("status", "in", GATE_HELD)
    .single();
  if (!idea) return;

  const { data: queued, error: rankError } = await supabase
    .from("content_ideas")
    .select("queue_rank")
    .eq("user_id", user.id)
    .eq("format", idea.format)
    .eq("status", "queued");
  if (rankError) throw new Error(rankError.message);

  const { error } = await supabase
    .from("content_ideas")
    .update({
      status: "queued",
      queue_rank: nextRank(queued.map((q) => q.queue_rank)),
      feedback_at: new Date().toISOString(),
      feedback_reason: null,
    })
    .eq("id", id)
    .eq("user_id", user.id);
  if (error) throw new Error(error.message);

  // Mirror to ClickUp. Awaited, because fire-and-forget work can be killed
  // after the response on Vercel; never throws.
  await syncQueuedIdeasToClickUp(supabase, user.id);
  revalidateContent();
}

export async function passIdea(formData: FormData) {
  const { supabase, user } = await requireContentOwner();
  const id = str(formData, "id");
  const reason = str(formData, "reason").trim().slice(0, 500);
  if (!id) return;
  const { error } = await supabase
    .from("content_ideas")
    .update({
      status: "rejected",
      queue_rank: null,
      feedback_reason: reason || null,
      feedback_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("user_id", user.id)
    .not("status", "in", GATE_HELD);
  if (error) throw new Error(error.message);
  // The reason is a taste note too; the fifth waiting note starts a proposal. Best effort:
  // the Pass has already happened and never fails here.
  try {
    if (reason && (await recordPassNote(supabaseTasteDb(supabase, user.id), id, reason)).due) await startProposalInBackground(user.id, "auto");
  } catch {
    /* the note is lost, the pass is not */
  }
  revalidateContent();
}

export async function archiveIdea(formData: FormData) {
  await changeRow(formData, ({ supabase, userId, id }) =>
    supabase.from("content_ideas").update({ status: "archived", queue_rank: null }).eq("id", id).eq("user_id", userId).neq("status", "gating")
  );
}

export async function reviveIdea(formData: FormData) {
  await changeRow(formData, ({ supabase, userId, id }) =>
    supabase.from("content_ideas").update(reviveFields(new Date())).eq("id", id).eq("user_id", userId).in("status", ["inbox", "queued"])
  );
}

export async function moveIdea(formData: FormData) {
  const { supabase, user } = await requireContentOwner();
  const id = str(formData, "id");
  const direction = str(formData, "direction") === "up" ? "up" : "down";
  const format = str(formData, "format");
  if (!id || !isOneOf(FORMATS, format)) return;

  const { data: ordered } = await supabase
    .from("content_ideas")
    .select("id, queue_rank, status, batch_date, feedback_at, created_at")
    .eq("user_id", user.id)
    .eq("format", format)
    .eq("status", "queued")
    .order("queue_rank", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: true });

  const ranks = ranksAfterMove(visibleQueue(ordered ?? [], new Date()), id, direction);
  if (!ranks) return;

  for (const row of ranks) {
    const { error } = await supabase
      .from("content_ideas")
      .update({ queue_rank: row.rank })
      .eq("id", row.id)
      .eq("user_id", user.id);
    if (error) throw new Error(error.message);
  }
  revalidateContent();
}

type PostRef = { url: string; platform: NonNullable<ReturnType<typeof platformFromUrl>>; externalId: string };

function postRef(url: string): PostRef | null {
  const platform = platformFromUrl(url);
  const externalId = platform ? externalIdFromUrl(url, platform) : "";
  return platform && externalId ? { url, platform, externalId } : null;
}

type PostedIdea = { id: string; format: Format; hook: string; pillar: string; hook_type: string };

/** Links the idea to its post row, or adds the row. The cron discovers posts with their true timestamp, so an existing row keeps its posted_at. */
async function recordPost(supabase: Client, userId: string, idea: PostedIdea, { url, platform, externalId }: PostRef): Promise<{ message: string } | null> {
  const { data: existing, error } = await supabase
    .from("content_posts")
    .select("id, tagged_at, tag_locks")
    .eq("user_id", userId)
    .eq("platform", platform)
    .eq("external_id", externalId)
    .maybeSingle();
  if (error) return error;
  const { hook_type } = idea;
  const link = { idea_id: idea.id, hook_used: idea.hook, pillar: idea.pillar };
  if (!existing) {
    const row = { user_id: userId, ...link, hook_type, platform, external_id: externalId, url, format: idea.format, posted_at: new Date().toISOString() };
    return (await supabase.from("content_posts").upsert(row, { onConflict: "user_id,platform,external_id" })).error;
  }
  // A hook type the tagging routine set, or Miguel corrected, is what the post did;
  // the idea's is only what it planned. The plan stays readable through idea_id.
  const keepHookType = existing.tagged_at !== null || existing.tag_locks.includes("hook_type");
  return (await supabase.from("content_posts").update(keepHookType ? link : { ...link, hook_type }).eq("id", existing.id).eq("user_id", userId)).error;
}

/** Work that follows a recorded post: a failure is logged, never returned. */
async function logged(what: string, work: Promise<unknown>): Promise<void> {
  try {
    await work;
  } catch (e) {
    console.error(`markPosted: could not ${what}`, e);
  }
}

// Returns the error instead of throwing: a thrown message is replaced with a
// generic one in production, and "that is not a post URL" must reach the user.
export async function markPosted(formData: FormData): Promise<{ error: string | null }> {
  const { supabase, user } = await requireContentOwner();
  const id = str(formData, "id");
  const ref = postRef(str(formData, "url").trim());
  if (!id || !ref) return { error: "Paste a post URL from Instagram, YouTube, beehiiv, or X." };

  const { data: idea } = await supabase
    .from("content_ideas")
    .select("id, format, hook, pillar, hook_type")
    .eq("id", id)
    .eq("user_id", user.id)
    .not("status", "in", GATE_HELD)
    .single();
  if (!idea) return { error: "Idea not found." };

  const postError = await recordPost(supabase, user.id, idea, ref);
  if (postError) return { error: postError.message };

  const { error } = await supabase.from("content_ideas").update({ status: "posted", queue_rank: null }).eq("id", id).eq("user_id", user.id);
  if (error) return { error: error.message };

  // The Obsidian file is the final now; the app keeps only idea.obsidian_path.
  await logged("delete drafts", deleteIdeaDrafts(supabase, user.id, id));
  // A brief's idea also links its experiment and tags the post.
  await logged("link the experiment", linkBriefExperiment(supabase, user.id, { ideaId: id, platform: ref.platform, externalId: ref.externalId, now: new Date() }));
  revalidateContent();
  return { error: null };
}

export async function allowSource(formData: FormData) {
  await changeRow(formData, ({ supabase, userId, id }) => supabase.from("content_sources").update({ status: "allowed" }).eq("id", id).eq("user_id", userId));
}

export async function denySource(formData: FormData) {
  await changeRow(formData, ({ supabase, userId, id }) =>
    supabase.from("content_sources").update({ status: "denied", requested_at: null }).eq("id", id).eq("user_id", userId)
  );
}

export async function addSourceRule(formData: FormData) {
  const { supabase, user } = await requireContentOwner();
  const kind = str(formData, "kind") === "deny" ? "deny" : "allow";
  const field = str(formData, "field") === "participant" ? "participant" : "title";
  const pattern = str(formData, "pattern").trim().slice(0, 200);
  if (!pattern) return;
  const { error } = await supabase
    .from("content_source_rules")
    .insert({ user_id: user.id, kind, field, pattern });
  if (error) throw new Error(error.message);
  revalidateContent();
}

export async function deleteSourceRule(formData: FormData) {
  await changeRow(formData, ({ supabase, userId, id }) => supabase.from("content_source_rules").delete().eq("id", id).eq("user_id", userId));
}

/**
 * "Mine this": open a recording to the next daily run and put it first in
 * line. Idempotent; a mined recording is left alone.
 */
export async function requestMining(formData: FormData) {
  await changeRow(formData, ({ supabase, userId, id }) =>
    supabase
      .from("content_sources")
      .update({ status: "allowed", requested_at: new Date().toISOString() })
      .eq("id", id)
      .eq("user_id", userId)
      .not("status", "in", "(mined,denied)")
  );
}

export type FoundActionResult = { error: string | null; count?: number; message?: string };

// Returns the error instead of throwing, like markPosted: a thrown message is
// replaced with a generic one in production, and "that page is private" must
// reach the user.
async function runFound(
  supabase: Client,
  userId: string,
  input: FoundInput
): Promise<FoundActionResult> {
  let generator;
  try {
    generator = anthropicIdeaGenerator();
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Claude is not configured." };
  }
  const deps: FoundDeps = {
    now: () => new Date(),
    fetchPage: (url) => fetchPublicPage(url),
    videoMeta: (id) => fetchVideoMeta(id, process.env.YOUTUBE_API_KEY),
    ...supabaseFoundDb(supabase, userId),
    context: () => buildContext(supabaseContextDb(supabase, userId), new Date()),
    generator,
    ingestDb: supabaseIngestDb(supabase, userId),
  };
  const result = await mineFound(deps, userId, input);
  if (!result.ok) return { error: result.error };
  // The ideas wait for the brand gate; they reach the Inbox once it passes them.
  sweepInBackground(userId, result.ideaIds);
  revalidateContent();
  return { error: null, count: result.count };
}

export async function addFoundContent(formData: FormData): Promise<FoundActionResult> {
  const { supabase, user } = await requireContentOwner();
  const parsed = await readFoundForm(formData);
  if (!parsed.ok) return { error: parsed.error };
  return runFound(supabase, user.id, parsed.input);
}

export async function regenerateFound(formData: FormData): Promise<FoundActionResult> {
  const { supabase, user } = await requireContentOwner();
  const sourceId = str(formData, "id");
  if (!sourceId) return { error: "Missing source." };
  return runFound(supabase, user.id, { kind: "again", sourceId, ...readOptions(formData) });
}

// Queue mode: used by the form when no ANTHROPIC_API_KEY is set. Saves the
// link or text file for Claude Code to mine (routines/content-found.md).
export async function queueFoundContent(formData: FormData): Promise<FoundActionResult> {
  const { supabase, user } = await requireContentOwner();
  const parsed = await readFoundForm(formData);
  if (!parsed.ok) return { error: parsed.error };
  if (parsed.input.kind === "again") return { error: "Missing source." };
  const deps: QueueDeps = {
    fetchPage: (url) => fetchPublicPage(url),
    videoMeta: (id) => fetchVideoMeta(id, process.env.YOUTUBE_API_KEY),
    ...supabaseFoundDb(supabase, user.id),
    ingestDb: supabaseIngestDb(supabase, user.id),
  };
  const result = await queueFound(deps, user.id, parsed.input);
  if (!result.ok) return { error: result.error };
  revalidateContent();
  return { error: null, message: result.message };
}
