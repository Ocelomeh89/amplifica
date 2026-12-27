import { WINDOW_DAYS, scorePosts } from "@/features/content/engine/baseline";
import { normalizePosts } from "@/features/content/engine/normalize";
import { PILLAR_SLUGS, pillarName, topicLabel } from "@/features/content/engine/brand";
import { decideFocus, focusCounts, untaggedEligible, type ExtraOutcome, type FocusEntry } from "@/features/content/engine/focus";
import {
  NO_REASON,
  WHY_TOOL_NAME,
  accountTiles,
  asOfFor,
  chicagoMidnight,
  gateWeek,
  groundedWhy,
  isWeekStart,
  pillarSpread,
  renderWhyTurn,
  reviewWeekFor,
  weekPosts,
  whyFacts,
  whyOutputSchema,
  whySystemPrompt,
  whyToolSchema,
  addDays,
  type ReviewData,
  type ReviewPost,
  type WhyInput,
} from "@/features/content/engine/review";
import { TAG_LABELS } from "@/features/content/engine/tags";
import type { PostRowForView } from "../metrics/performance";
import type { ToolCaller } from "../claude";
import { applyReviewFocus, focusState, type FocusDb } from "./focus";
import type { Topic } from "../topics";
import { DAY } from "../job";

// Builds and stores one week's review: reads the world as of the Monday after the week, decides the two lists and
// stores them, works out the page's sections, and asks Claude once to explain the posts. Everything but the why
// sentences is computed here, so a failed Claude call never costs the review or the lists.

export interface ReviewDb {
  /** Every post and snapshot from before `before`. */
  posts(before: Date): Promise<PostRowForView[]>;
  followers(from: string, to: string): Promise<{ day: string; followers: number }[]>;
  gateIdeas(from: Date, to: Date): Promise<Parameters<typeof gateWeek>[0]>;
  topics(): Promise<Topic[]>;
  extra(windowStart: Date): Promise<ExtraOutcome[]>;
  focus: FocusDb;
  /** The newest week_start already stored, or null. */
  newestWeek(): Promise<string | null>;
  /** Upserts on (user_id, week_start). Leaves best_times, plan and replies_owed alone. */
  save(row: { week_start: string; narrative_md: string; double_down: FocusEntry[]; stop: FocusEntry[]; review: ReviewData; built_at: string }): Promise<void>;
}

type Built = { ok: true; week_start: string; url: string; line: ReviewData["line"]; double_down: number; skip: number; untagged: number; why: string };
export type BuildResult = { status: 200; body: Built } | { status: 400; body: { error: string } };
const WHY_TOKENS = 3000;
const FOLLOWER_LOOKBACK_DAYS = 14 * 7 + 3;

type Explained = Pick<ReviewData, "worked" | "didnt" | "why"> & { narrative: string };

/**
 * The why call: one per review, for the posts that worked and the ones that did not. A failed call costs the
 * sentences, never the review.
 */
async function explain(db: ReviewDb, caller: ToolCaller | null, sections: Pick<ReviewData, "worked" | "didnt">, all: PostRowForView[], counts: ReturnType<typeof focusCounts>): Promise<Explained> {
  const { worked, didnt } = sections;
  const posts = [...worked, ...didnt];
  if (posts.length === 0) return { worked, didnt, why: "none", narrative: "" };

  const topics = await db.topics().catch((): Topic[] => []);
  const byId = new Map(all.map((p) => [p.id, p]));
  const tagsOf = (id: string) => {
    const row = byId.get(id);
    return { hook_type: row?.hook_type ?? "", topic: row?.topic ?? "", pillar: row?.message ?? "" };
  };
  const input = (verdict: WhyInput["verdict"]) => (p: ReviewPost): WhyInput => {
    const { hook_type, topic, pillar } = tagsOf(p.id);
    return {
      id: p.id,
      title: p.title,
      verdict,
      n_views: p.n_views,
      hook_type: TAG_LABELS[hook_type] ?? hook_type,
      topic: topic ? topicLabel(topic, topics) : "",
      pillar: (PILLAR_SLUGS as readonly string[]).includes(pillar) ? pillarName(pillar) : "",
      second: p.second ? `${p.second.value} ${p.second.metric}` : "",
    };
  };
  const withWhy = (whyOf: (id: string) => string) => {
    const add = (p: ReviewPost): ReviewPost => ({ ...p, why: whyOf(p.id) });
    return { worked: worked.map(add), didnt: didnt.map(add) };
  };

  try {
    if (!caller) throw new Error("no Claude caller");
    const raw = await caller.call({
      system: whySystemPrompt(),
      text: renderWhyTurn({ posts: [...worked.map(input("worked")), ...didnt.map(input("didnt"))], counts, topics }),
      tool: { name: WHY_TOOL_NAME, description: "Record one sentence per post and one for the week.", schema: whyToolSchema() },
      maxTokens: WHY_TOKENS,
    });
    const { whys, summary } = whyOutputSchema(posts.map((p) => p.id)).parse(raw);
    const sentences = new Map(whys.map((w) => [w.id, w.why]));
    return { ...withWhy((id) => groundedWhy(sentences.get(id) ?? NO_REASON, whyFacts(tagsOf(id), counts, topics))), why: "ok", narrative: summary };
  } catch (e) {
    console.error("weekly review: the why call failed", e instanceof Error ? e.message : e);
    return { ...withWhy(() => NO_REASON), why: "failed", narrative: "" };
  }
}

export async function buildReview(db: ReviewDb, caller: ToolCaller | null, a: { weekStart?: string; now: Date }): Promise<BuildResult> {
  const weekStart = a.weekStart ?? reviewWeekFor(a.now);
  if (!isWeekStart(weekStart)) return { status: 400, body: { error: "week_start must be a Monday" } };
  const asOf = asOfFor(weekStart);
  if (asOf.getTime() > a.now.getTime()) return { status: 400, body: { error: "week_not_finished" } };

  // The world as of the review day, so a rebuild on any later day gives the same lists.
  const all = await db.posts(asOf);
  const instagram = all.filter((p) => p.platform === "instagram");
  const scores = new Map(scorePosts(all, asOf).scores.map((s) => [s.id, s]));
  const windowStart = new Date(asOf.getTime() - WINDOW_DAYS * DAY);
  const counts = focusCounts(instagram, scores, windowStart, await db.extra(windowStart));

  const decided = decideFocus(counts, focusState(await db.focus.rows(), weekStart));
  const newest = weekStart >= ((await db.newestWeek()) ?? weekStart);
  // Untagged eligible Reels cannot be counted: while there are any, no new skip is decided, because a 90-day skip must not
  // rest on a half-tagged sample. The lists are applied after the review is saved, so a failed build leaves no skip behind.
  const untagged = untaggedEligible(instagram, scores, windowStart);
  const holdSkips = untagged > 0;
  const stop = holdSkips ? [] : decided.skip;

  const weekFrom = chicagoMidnight(weekStart);
  const { worked, didnt, usual, too_early } = weekPosts(instagram, scores, normalizePosts(all, asOf), weekStart, asOf);
  const line = { posts: worked.length + didnt.length + usual.length + too_early.length, beat: worked.length, far_below: didnt.length };
  const followers = await db.followers(addDays(weekStart, -FOLLOWER_LOOKBACK_DAYS), addDays(weekStart, 7));
  const gate = gateWeek(await db.gateIdeas(weekFrom, asOf), weekFrom, asOf);
  const { narrative, why, ...explained } = await explain(db, caller, { worked, didnt }, all, counts);

  const review: ReviewData = {
    week_start: weekStart,
    as_of: asOf.toISOString(),
    line,
    tiles: accountTiles(all, followers, weekStart, asOf),
    ...explained,
    usual,
    too_early,
    pillars: pillarSpread(instagram, scores, weekStart, asOf),
    gate,
    untagged,
    why,
  };
  await db.save({ week_start: weekStart, narrative_md: narrative, double_down: decided.doubleDown, stop, review, built_at: a.now.toISOString() });
  await applyReviewFocus(db.focus, { weekStart, newest, decided, holdSkips });
  return { status: 200, body: { ok: true, week_start: weekStart, url: `/content/review/${weekStart}`, line, double_down: decided.doubleDown.length, skip: stop.length, untagged, why } };
}
