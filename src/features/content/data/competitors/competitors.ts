import { VIRAL_FROM } from "@/features/content/engine/baseline";
import { chicagoIsoDate } from "@/features/content/engine/best-times";
import {
  COMPETITOR_TAG_MODEL,
  COMPETITOR_TAG_TOOL,
  competitorTagSchema,
  competitorTagSystemPrompt,
  competitorTagToolSchema,
  renderCompetitorTagTurn,
  type CompetitorTagsOut,
} from "@/features/content/engine/competitor-tags";
import {
  FIRST_PULL_DAYS,
  REPULL_DAYS,
  RUN_STALE_HOURS,
  creatorMedians,
  isFresh,
  mapApifyItems,
  multipleOf,
  normalizeUsername,
  pullWindowDays,
  type CompetitorPostIn,
  type CreatorMedian,
  type CreatorStatus,
} from "@/features/content/engine/competitors";
import type { ToolCaller } from "../claude";
import type { ApifyClient } from "../pulls/apify";
import { TODAY_MIN_SECONDS } from "../today/today";
import { DAY } from "../job";
import { messageOf } from "@/shared/guards";

// Slice 6: watched creators and their Reels. Everything here runs against CompetitorsDb
// and ApifyClient so the flow is tested without a database or a scrape. The cron entry
// points never throw for one bad run or post; they report and move on.

const HOUR = 3_600_000;
/** Popular, fresh posts tagged per cron, at most. */
export const TAG_PER_RUN = 5;
/** Seconds one tagging call is allowed, on top of what the Today tail keeps. */
export const TAG_SECONDS = 45;

export type CreatorRow = { id: string; username: string; status: CreatorStatus; last_pulled_at: string | null; last_pull_status: "ready" | "failed" | null };
export type CompetitorRunRow = {
  id: string;
  apify_run_id: string;
  status: "pending" | "ready" | "failed";
  error: string;
  started_at: string;
  finished_at: string | null;
  cost_usd: number | null;
  items: number | null;
  usernames: string[];
};
export type CompetitorTagColumns = {
  hook_type: string;
  onscreen_text: string;
  cover_face: boolean | null;
  cover_text: boolean | null;
  cover_number: boolean | null;
  cta_type: string;
  post_style: string;
  message: string;
  hook_text: string;
  tag_confidence: Record<string, number>;
  pushes_belief: string | null;
  format_note: string | null;
};
export type CompetitorPostRow = CompetitorPostIn & CompetitorTagColumns & { id: string; creator_id: string; tagged_at: string | null; briefed_at: string | null };

export type PopularPost = { id: string; url: string; posted_at: string; multiple: number; briefed: boolean };
export type CreatorsPage = { creators: (CreatorRow & CreatorMedian & { popular: PopularPost[] })[]; lastRun: CompetitorRunRow | null };

export interface CompetitorsDb {
  creators(): Promise<CreatorRow[]>;
  /** Insert, or set an existing creator back to watching. */
  upsertCreator(username: string): Promise<void>;
  removeCreator(id: string): Promise<void>;
  /** `at` null keeps last_pulled_at: it is the last successful pull, which decides the 90-day first window. */
  setCreatorPull(ids: string[], at: string | null, status: "ready" | "failed"): Promise<void>;
  latestRun(): Promise<CompetitorRunRow | null>;
  pendingRuns(): Promise<CompetitorRunRow[]>;
  insertRun(apifyRunId: string, startedAt: string, usernames: string[]): Promise<string>;
  updateRun(id: string, patch: Partial<Omit<CompetitorRunRow, "id" | "apify_run_id" | "started_at" | "usernames">>): Promise<void>;
  /** Insert, or update views, likes, comments, thumbnail and pulled_at on an existing shortcode. Returns rows written. */
  upsertPosts(posts: (CompetitorPostIn & { creator_id: string })[], pulledAt: string): Promise<number>;
  /** Every stored post since the instant, for the per-creator medians. */
  postsForMedians(since: string): Promise<{ creator_id: string; posted_at: string; views: number | null }[]>;
  /** Untagged posts of watching creators posted since the instant. */
  untaggedRecent(since: string): Promise<CompetitorPostRow[]>;
  saveTags(postId: string, tags: CompetitorTagsOut, at: string): Promise<void>;
  /** Posts of every creator since the instant, for the Creators page. */
  recentPosts(since: string): Promise<CompetitorPostRow[]>;
}

const isMonday = (now: Date) => new Date(`${chicagoIsoDate(now)}T12:00:00Z`).getUTCDay() === 1;

export async function addCreator(db: CompetitorsDb, raw: string): Promise<{ error: string | null }> {
  const username = normalizeUsername(raw);
  if (!username) return { error: "That isn't an Instagram username." };
  await db.upsertCreator(username);
  return { error: null };
}

/** Monday (or forced): one Apify run for every watching creator. Never while a run is pending. */
export async function startWeeklyPull(db: CompetitorsDb, apify: ApifyClient, now: Date, force: boolean): Promise<{ started: boolean; error: string | null }> {
  try {
    const watching = (await db.creators()).filter((c) => c.status === "watching");
    if (watching.length === 0) return { started: false, error: null };
    if ((await db.pendingRuns()).length > 0) return { started: false, error: null };
    if (!force) {
      if (!isMonday(now)) return { started: false, error: null };
      const latest = await db.latestRun();
      if (latest && now.getTime() - new Date(latest.started_at).getTime() < 6 * DAY) return { started: false, error: null };
    }
    const { runId } = await apify.startRun({ usernames: watching.map((c) => c.username), newerThanDays: pullWindowDays(watching) });
    await db.insertRun(runId, now.toISOString(), watching.map((c) => c.username));
    return { started: true, error: null };
  } catch (e) {
    return { started: false, error: messageOf(e) };
  }
}

/** What reading one pending run came to. */
type RunOutcome = { result: "waiting" } | { result: "failed"; error: string } | { result: "ready"; stored: number; costUsd: number | null };

async function readRun(db: CompetitorsDb, apify: ApifyClient, run: CompetitorRunRow, pulled: CreatorRow[], now: Date): Promise<RunOutcome> {
  const state = await apify.getRun(run.apify_run_id);
  if (state.status === "pending") {
    const isStale = now.getTime() - new Date(run.started_at).getTime() > RUN_STALE_HOURS * HOUR;
    return isStale ? { result: "failed", error: "timed out" } : { result: "waiting" };
  }
  if (state.status === "failed") return { result: "failed", error: state.error || "failed" };
  if (!state.datasetId) return { result: "failed", error: "the run returned no dataset" };
  const since = new Map(
    pulled.map((c) => [c.username, new Date(now.getTime() - (c.last_pulled_at === null ? FIRST_PULL_DAYS : REPULL_DAYS) * DAY)])
  );
  const idOf = new Map(pulled.map((c) => [c.username, c.id]));
  const posts = mapApifyItems(await apify.datasetItems(state.datasetId), since).flatMap((p) => {
    const creator_id = idOf.get(p.username);
    return creator_id ? [{ ...p, creator_id }] : [];
  });
  return { result: "ready", stored: posts.length > 0 ? await db.upsertPosts(posts, now.toISOString()) : 0, costUsd: state.costUsd };
}

/**
 * Reads every finished run into posts; marks failed and stale runs. One run's error never
 * stops the next: it is returned in `errors` (and logged) so the cron reply says why.
 */
export async function collectRuns(db: CompetitorsDb, apify: ApifyClient, now: Date): Promise<{ stored: number; failed: number; errors: string[] }> {
  const out = { stored: 0, failed: 0, errors: [] as string[] };
  const runs = await db.pendingRuns();
  if (runs.length === 0) return out;
  const watching = (await db.creators()).filter((c) => c.status === "watching");
  const at = now.toISOString();
  for (const run of runs) {
    // Only the creators a run pulled get its outcome; one added while it ran stays never-pulled.
    const pulled = watching.filter((c) => run.usernames.includes(c.username));
    const ids = pulled.map((c) => c.id);
    try {
      const outcome = await readRun(db, apify, run, pulled, now);
      switch (outcome.result) {
        case "waiting":
          break;
        case "failed":
          await db.updateRun(run.id, { status: "failed", error: outcome.error, finished_at: at });
          await db.setCreatorPull(ids, null, "failed");
          out.failed += 1;
          break;
        case "ready":
          await db.updateRun(run.id, { status: "ready", finished_at: at, items: outcome.stored, cost_usd: outcome.costUsd });
          await db.setCreatorPull(ids, at, "ready");
          out.stored += outcome.stored;
      }
    } catch (e) {
      // Left pending: the next cron tries again, and the 48-hour rule ends it.
      console.error("content competitor run", run.apify_run_id, messageOf(e));
      out.errors.push(`run ${run.apify_run_id}: ${messageOf(e)}`);
    }
  }
  return out;
}

/** The posts at least `VIRAL_FROM` times their creator's median, with that multiple. */
function popularPosts(posts: CompetitorPostRow[], medianOf: (p: CompetitorPostRow) => CreatorMedian | undefined): { p: CompetitorPostRow; multiple: number }[] {
  return posts.flatMap((p) => {
    const multiple = multipleOf(p.views, medianOf(p));
    return multiple !== null && multiple >= VIRAL_FROM ? [{ p, multiple }] : [];
  });
}

/** Popular, fresh, untagged posts, best first. */
export function tagCandidates(posts: CompetitorPostRow[], medians: Map<string, CreatorMedian>, day: string): CompetitorPostRow[] {
  const fresh = posts.filter((p) => p.tagged_at === null && isFresh(p.posted_at, day));
  return popularPosts(fresh, (p) => medians.get(p.creator_id))
    .sort((a, b) => b.multiple - a.multiple)
    .map((x) => x.p);
}

/** Tags up to five popular posts with Claude, while the Today tail still has its time. */
export async function tagPopular(db: CompetitorsDb, caller: ToolCaller, now: Date, timeLeft: () => number): Promise<{ tagged: number }> {
  const medians = creatorMedians(await db.postsForMedians(new Date(now.getTime() - 90 * DAY).toISOString()), now);
  const candidates = tagCandidates(await db.untaggedRecent(new Date(now.getTime() - 15 * DAY).toISOString()), medians, chicagoIsoDate(now)).slice(0, TAG_PER_RUN);
  let tagged = 0;
  for (const p of candidates) {
    if (timeLeft() < TODAY_MIN_SECONDS + TAG_SECONDS) break;
    try {
      const raw = await caller.call({
        system: competitorTagSystemPrompt(),
        text: renderCompetitorTagTurn({ username: p.username, caption: p.caption, duration_seconds: p.duration_seconds }),
        ...(p.thumbnail_url ? { image: { url: p.thumbnail_url } } : {}),
        tool: { name: COMPETITOR_TAG_TOOL, description: "Record the labels for this Reel.", schema: competitorTagToolSchema() },
        model: COMPETITOR_TAG_MODEL,
        maxTokens: 1500,
      });
      const parsed = competitorTagSchema.safeParse(raw);
      if (!parsed.success) continue;
      await db.saveTags(p.id, parsed.data, new Date().toISOString());
      tagged += 1;
    } catch (e) {
      console.error("content competitor tag", p.shortcode, messageOf(e));
    }
  }
  return { tagged };
}

/** Each creator with their median and their popular posts in the window; removed creators last. */
export function buildCreatorsPage(creators: CreatorRow[], posts: CompetitorPostRow[], lastRun: CompetitorRunRow | null, now: Date): CreatorsPage {
  const medians = creatorMedians(posts, now);
  const rows = creators.filter((c) => c.status === "watching" || c.status === "removed").map((c) => {
    const m = medians.get(c.id) ?? { median: null, count: 0, thin: true };
    const popular = popularPosts(posts.filter((p) => p.creator_id === c.id), () => m)
      .sort((a, b) => b.p.posted_at.localeCompare(a.p.posted_at))
      .map((x) => ({ id: x.p.id, url: x.p.url, posted_at: x.p.posted_at, multiple: x.multiple, briefed: x.p.briefed_at !== null }));
    return { ...c, ...m, popular };
  });
  rows.sort((a, b) => (a.status === b.status ? a.username.localeCompare(b.username) : a.status === "watching" ? -1 : 1));
  return { creators: rows, lastRun };
}
