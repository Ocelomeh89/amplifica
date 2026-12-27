import { chicagoIsoDate } from "@/features/content/engine/best-times";
import {
  RECREATE_DAILY_CAP,
  RECREATE_TOOL_NAME,
  recreateOutputSchema,
  recreateSystemPrompt,
  recreateToolSchema,
  recreatedIdea,
  renderRecreateTurn,
  type RecreateMode,
  type RecreateOption,
  type RecreateSource,
  type RecreateStatus,
  type RecreatedIdea,
} from "@/features/content/engine/recreate";
import type { WinnerInsights } from "@/features/content/engine/winners";
import type { ToolCaller } from "../claude";
import { gateColumns, gateOptions } from "../gate/brand-gate";
import type { Topic } from "../topics";
import type { ActiveFocus } from "@/features/content/engine/focus";
import { NOT_REPLACEABLE, capReached, checkedOption, goneError, parsedOrThrow, pickCard, reviewContext, runCard, staleBefore } from "../cards";

export const NO_BRAND_OPTION = "None of the options met the brand standard.";

// Recreate, behind an interface so every branch is testable without a database:
// start a card, let the job write its options, pick one atomically.

export type RecreationRow = {
  id: string;
  source_post_id: string;
  mode: RecreateMode;
  status: RecreateStatus;
  options: RecreateOption[];
  error: string;
  idea_id: string | null;
  created_at: string;
};

/** A card on the Inbox: the recreation with its source post's thumbnail and caption. */
export type OpenRecreation = RecreationRow & { source: { id: string; thumbnail_url: string; caption: string } };

export type SourceBasics = { id: string; hook_type: string; pillar: string; tagged_at: string | null };

export type RecreateContext = {
  post: SourceBasics;
  source: RecreateSource;
  insights: WinnerInsights;
  winnerHooks: string[];
  recentHooks: string[];
};

export interface RecreateDb {
  /** Marks the post's pending rows created before `before` (ISO) as failed with "Timed out". */
  expireStale(postId: string, before: string): Promise<void>;
  /** Rows created since this ISO instant, whatever their status. */
  countSince(since: string): Promise<number>;
  live(postId: string, mode: RecreateMode): Promise<RecreationRow | null>;
  /** The new row's id, or null when a live row for this post and mode already exists. */
  insertPending(postId: string, mode: RecreateMode): Promise<string | null>;
  get(id: string): Promise<RecreationRow | null>;
  /** Writes the outcome only while the row is still pending. */
  finish(id: string, patch: { status: "ready"; options: RecreateOption[] } | { status: "failed"; error: string }): Promise<void>;
  /** ready to picked in one conditional update. Null when the row was not ready. */
  claim(id: string, index: number): Promise<RecreationRow | null>;
  unclaim(id: string): Promise<void>;
  linkIdea(id: string, ideaId: string): Promise<void>;
  insertIdea(idea: RecreatedIdea & ReturnType<typeof gateColumns>): Promise<string>;
  /** ready or failed to discarded. False when it was neither. */
  discard(id: string): Promise<boolean>;
  sourceBasics(postId: string): Promise<SourceBasics | null>;
  sourceContext(postId: string, now: Date): Promise<RecreateContext | null>;
  /** The owner's topic list, for the brand gate. */
  topics(): Promise<Topic[]>;
  /** The review's active skip and double-down lists on a day. */
  focus(day: string): Promise<ActiveFocus>;
}

export type StartResult = { ok: true; id: string } | { ok: false; error: string; liveId?: string };

const LIVE_EXISTS = "There is already a card for this post in your Inbox.";

/** The post exists and is tagged; any dead pending run of it is cleared so it cannot block a new one. */
async function checkPost(db: RecreateDb, postId: string, now: Date): Promise<string | null> {
  const post = await db.sourceBasics(postId);
  if (!post) return "That post was not found.";
  if (post.tagged_at === null) return "Tag this post first.";
  await db.expireStale(postId, staleBefore(now));
  return null;
}

const checkCap = (db: RecreateDb, now: Date) => capReached(db, RECREATE_DAILY_CAP, "recreations", now);

export async function startRecreation(db: RecreateDb, postId: string, mode: RecreateMode, now: Date): Promise<StartResult> {
  const postError = await checkPost(db, postId, now);
  if (postError) return { ok: false, error: postError };

  const live = await db.live(postId, mode);
  if (live) return { ok: false, error: LIVE_EXISTS, liveId: live.id };

  const capError = await checkCap(db, now);
  if (capError) return { ok: false, error: capError };

  const id = await db.insertPending(postId, mode);
  if (id === null) return { ok: false, error: LIVE_EXISTS };
  return { ok: true, id };
}

/** Writes the row's outcome. Never throws. */
export function runRecreation(db: RecreateDb, caller: ToolCaller, id: string, now: Date): Promise<void> {
  return runCard(db, id, async () => {
    const row = await db.get(id);
    if (row?.status !== "pending") return null;
    const ctx = await db.sourceContext(row.source_post_id, now);
    if (!ctx) throw new Error("The source post is gone.");
    const { source, insights, winnerHooks, recentHooks } = ctx;
    const { review, topics } = await reviewContext(db, now);
    const raw = await caller.call({
      system: recreateSystemPrompt(review),
      text: renderRecreateTurn({ mode: row.mode, source, insights, winnerHooks, recentHooks }),
      tool: { name: RECREATE_TOOL_NAME, description: "Record the 3 options for the new Reel.", schema: recreateToolSchema() },
      maxTokens: 4000,
    });
    const { options } = parsedOrThrow(recreateOutputSchema(row.mode, source.message).safeParse(raw));
    // The brand gate: an option that misses the standard is dropped, never shown.
    const kept = await gateOptions(caller, options, ({ hook, angle, topic }) => ({ hook, angle, topic }), "reel", topics);
    if (kept.length === 0) throw new Error(NO_BRAND_OPTION);
    return kept;
  });
}

export function pickOption(db: RecreateDb, id: string, index: number, now: Date): Promise<{ ideaId: string } | { error: string }> {
  return pickCard(db, id, index, "options", async (row) => {
    const post = await db.sourceBasics(row.source_post_id);
    if (!post) throw new Error("missing post");
    const option = checkedOption(row.options[index], "These options are from before the brand check. Press Regenerate.");
    const ideaId = await db.insertIdea({ ...recreatedIdea(option, post, chicagoIsoDate(now)), ...gateColumns(option.gate, now) });
    await db.linkIdea(id, ideaId);
    return { ideaId };
  });
}

/** Replaces a ready or failed card: discard it, then start a new run for the same post and mode. */
export async function regenerate(db: RecreateDb, id: string, now: Date): Promise<StartResult> {
  const row = await db.get(id);
  if (!row) return { ok: false, error: goneError("options") };
  // Check before discarding: a refused start must not cost Miguel the card he has. A dead pending run is
  // expired here first, so it can be discarded below.
  const refused = (await checkPost(db, row.source_post_id, now)) ?? (await checkCap(db, now));
  if (refused) return { ok: false, error: refused };
  if (!(await db.discard(id))) return { ok: false, error: NOT_REPLACEABLE };
  return startRecreation(db, row.source_post_id, row.mode, now);
}
