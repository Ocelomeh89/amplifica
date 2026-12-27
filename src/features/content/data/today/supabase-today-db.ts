import type { Json } from "@/shared/supabase/database.types";
import { NO_MULTIPLIER, VIRAL_FROM, WINDOW_DAYS, scorePosts } from "@/features/content/engine/baseline";
import { creatorMedians, isFresh, multipleOf } from "@/features/content/engine/competitors";
import { SOURCE_VALUES, evidenceCounts, outcomeOf, tallyRows, type SourceValue } from "@/features/content/engine/experiments";
import { orderForToday } from "@/features/content/engine/focus";
import { normalizePosts } from "@/features/content/engine/normalize";
import { supabaseCompetitorsDb } from "../competitors/supabase-competitors-db";
import { queries, toJson, type Client } from "../db";
import { DAY, MINUTE } from "../job";
import { loadPostsForMath } from "../metrics/performance";
import { loadQueued } from "../queries";
import { hookOf, loadActiveRules, loadFocus, loadHeldIdeaIds, loadRecentHooks } from "../shared-reads";
import { loadJudgedOutcomes } from "../test-lab/supabase-tests-db";
import { loadTopics } from "../topics";
import { STALE_RUN_MINUTES, type BriefView, type CompetitorCandidate, type ExperimentRow, type OnDemandRun, type RunRow, type TodayDb } from "./today";
import { fromJson } from "@/shared/guards";

const WINNER_HOOKS = 10;
const LIVE = ["open", "posted", "judged", "unjudged"] as const;
const EXP_COLUMNS =
  "id, idea_id, day, slot, kind, moment, variable, value, recipe, reason, status, post_id, judge_at, verdict, judge_metrics, judged_at, competitor_post_id, created_at";
const RUN_COLUMNS = "id, day, kind, status, experiment_id, error, created_at";
const IDEA_COLUMNS = "id, title, hook, pillar, hook_alt, status, hook_type, topic";

type StoredExperiment = Omit<ExperimentRow, "recipe" | "judge_metrics"> & { recipe: Json; judge_metrics: Json };
const toExp = (r: StoredExperiment): ExperimentRow => ({ ...r, recipe: fromJson(r.recipe), judge_metrics: fromJson(r.judge_metrics) });

const isOnDemand = (r: RunRow): r is OnDemandRun => r.kind === "swap" || r.kind === "moment";
const unique = (ids: (string | null)[]): string[] => [...new Set(ids.filter((id): id is string => id !== null && id !== ""))];
const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]));

/** Every query filters by the owner: the cron and the background jobs run with the admin client, which bypasses RLS. */
export function supabaseTodayDb(client: Client, userId: string): TodayDb & { postSources(ideaIds: string[]): Promise<Map<string, SourceValue>> } {
  const q = queries("today");
  const experiments = () => client.from("content_experiments");
  const runs = () => client.from("content_today_runs");
  const ideas = () => client.from("content_ideas");
  const competitors = supabaseCompetitorsDb(client, userId);

  /** Idea id to source value, for ideas hanging from a competitor source. Others are own. */
  const postSources = async (ideaIds: string[]): Promise<Map<string, SourceValue>> => {
    if (ideaIds.length === 0) return new Map();
    const rows = await q.rows("idea sources", ideas().select("id, source_id").eq("user_id", userId).in("id", ideaIds));
    const sourceIds = unique(rows.map((i) => i.source_id));
    if (sourceIds.length === 0) return new Map();
    const sources = byId(
      await q.rows("competitor sources", client.from("content_sources").select("id, kind, meta").eq("user_id", userId).eq("kind", "competitor").in("id", sourceIds))
    );
    return new Map(
      rows.flatMap((i): [string, SourceValue][] => {
        const source = sources.get(i.source_id ?? "");
        if (!source) return [];
        const angle = fromJson<{ angle?: string } | null>(source.meta)?.angle;
        return [[i.id, SOURCE_VALUES.find((v) => v === angle) ?? "competitor-take"]];
      })
    );
  };

  const evidence: TodayDb["evidence"] = async (now) => {
    const loaded = await loadPostsForMath(client, userId);
    const sources = await postSources(unique(loaded.map((p) => p.idea_id)));
    const posts = loaded.map((p) => ({ ...p, source: sources.get(p.idea_id ?? "") ?? ("own" as const) }));
    const scores = byId(scorePosts(posts, now).scores);
    const windowStart = new Date(now.getTime() - WINDOW_DAYS * DAY);
    const views = (id: string) => scores.get(id)?.multiplier.n_views ?? 0;
    const winners = posts.filter((p) => p.media_type === "reel" && p.tagged_at !== null && outcomeOf(scores.get(p.id)?.status ?? null) === "won");
    return {
      // A judged Trial Reel test counts for its variable beside the normal posts.
      ev: evidenceCounts(posts, scores, windowStart, await loadJudgedOutcomes(client, userId, windowStart)),
      winnerHooks: winners.sort((a, b) => views(b.id) - views(a.id)).slice(0, WINNER_HOOKS).map(hookOf).filter(Boolean),
      recentHooks: await loadRecentHooks(client, userId, "today", posts, now),
    };
  };

  return {
    postSources,
    evidence,
    topics: () => loadTopics(client, userId),
    focus: (day) => loadFocus(client, userId, day),
    activeRules: () => loadActiveRules(client, userId, "today"),

    liveTests: () => q.rows("live tests", experiments().select("variable, value").eq("user_id", userId).in("status", ["open", "posted"])),
    liveSlots: async (day) => (await q.rows("live slots", experiments().select(EXP_COLUMNS).eq("user_id", userId).eq("day", day).in("status", LIVE))).map(toExp),

    async unclaimedInboxIdeas(limit, focus) {
      // Any experiment, live or not: an expired or skipped brief stays in the Inbox but is not picked again.
      const claimed = await q.rows("claimed", experiments().select("idea_id").eq("user_id", userId));
      const taken = new Set([...claimed.map((c) => c.idea_id), ...(await loadHeldIdeaIds(client, userId, "today"))]);
      const inbox = await q.rows(
        "inbox",
        ideas()
          .select(IDEA_COLUMNS)
          .eq("user_id", userId)
          .eq("status", "inbox")
          .eq("format", "reel")
          .order("score", { ascending: false })
          .order("created_at", { ascending: false })
          .limit(100)
      );
      return orderForToday(inbox.filter((i) => !taken.has(i.id)), focus).slice(0, limit);
    },

    idea: (id) => q.first("idea", ideas().select(IDEA_COLUMNS).eq("user_id", userId).eq("id", id).limit(1)),

    async getExperiment(id) {
      const row = await q.first("experiment", experiments().select(EXP_COLUMNS).eq("user_id", userId).eq("id", id).limit(1));
      return row && toExp(row);
    },

    insertExperiment: (row) =>
      q.insertedId("insert experiment", experiments().insert({ ...row, user_id: userId, recipe: toJson(row.recipe), judge_metrics: toJson(row.judge_metrics) }).select("id")),

    updateExperiment: (id, { judge_metrics, ...patch }) =>
      q.run("update experiment", experiments().update({ ...patch, ...(judge_metrics && { judge_metrics: toJson(judge_metrics) }) }).eq("id", id).eq("user_id", userId)),

    async patchIdea(id, { outline, gate, ...patch }) {
      const before = await q.first(
        "idea read",
        ideas().select("hook, hook_alt, hook_type, title, outline, status, score, gate, pillar, topic").eq("id", id).eq("user_id", userId).in("status", ["inbox", "queued"]).limit(1)
      );
      if (!before) return null;
      const written = await q.changed(
        "idea patch",
        ideas()
          .update({ ...patch, outline: toJson(outline), ...(gate && { gate: toJson(gate) }) })
          .eq("id", id)
          .eq("user_id", userId)
          .in("status", ["inbox", "queued"])
          .select("id")
      );
      return written ? before : null;
    },

    restoreIdea: (id, snapshot) =>
      q.run("idea restore", ideas().update({ ...snapshot, outline: toJson(snapshot.outline), gate: toJson(snapshot.gate ?? null) }).eq("id", id).eq("user_id", userId)),

    returnToInbox: (ideaId) =>
      q.run("idea inbox", ideas().update({ status: "inbox", queue_rank: null }).eq("id", ideaId).eq("user_id", userId).eq("status", "queued")),

    insertMomentSource: (moment, day) =>
      q.insertedId(
        "moment source",
        client
          .from("content_sources")
          .insert({ user_id: userId, kind: "manual", external_id: `moment-${day}-${crypto.randomUUID().slice(0, 8)}`, title: moment.slice(0, 120), status: "mined" })
          .select("id")
      ),

    insertMomentIdea: ({ outline, chain_key: _notAColumn, ...idea }, gate) =>
      q.insertedId(
        "moment idea",
        ideas()
          .insert({
            user_id: userId,
            ...idea,
            outline: toJson(outline),
            status: "queued",
            ...(gate && { gate: toJson(gate), pillar: gate.result.pillar ?? idea.pillar, topic: gate.result.topic ?? "" }),
          })
          .select("id")
      ),

    runFor: (day, kind) =>
      q.first("run", runs().select(RUN_COLUMNS).eq("user_id", userId).eq("day", day).eq("kind", kind).order("created_at", { ascending: false }).limit(1)),
    getRun: (id) => q.first("run", runs().select(RUN_COLUMNS).eq("user_id", userId).eq("id", id).limit(1)),
    insertRun: ({ day, kind }) => q.insertUnlessTaken("insert run", runs().insert({ user_id: userId, day, kind }).select("id")),
    updateRun: (id, patch) => q.run("update run", runs().update(patch).eq("id", id).eq("user_id", userId)),
    countRunsSince: (since) =>
      q.count("count", runs().select("id", { count: "exact", head: true }).eq("user_id", userId).in("kind", ["swap", "moment", "makenow"]).gte("created_at", since)),

    openBefore: async (day) => (await q.rows("open before", experiments().select(EXP_COLUMNS).eq("user_id", userId).eq("status", "open").lt("day", day))).map(toExp),

    async postedToJudge() {
      const rows = await q.rows("posted", experiments().select(EXP_COLUMNS).eq("user_id", userId).eq("status", "posted"));
      const postIds = rows.flatMap((r) => r.post_id ?? []);
      if (postIds.length === 0) return [];
      const posts = byId(await q.rows("posted at", client.from("content_posts").select("id, posted_at").eq("user_id", userId).in("id", postIds)));
      return rows.flatMap((r) => {
        const post = posts.get(r.post_id ?? "");
        return post ? [{ exp: toExp(r), posted_at: post.posted_at }] : [];
      });
    },

    async postMath(postIds, now) {
      const posts = await loadPostsForMath(client, userId);
      const scores = byId(scorePosts(posts, now).scores);
      const normalized = byId(normalizePosts(posts, now));
      return new Map(
        postIds.map((id) => {
          const n = normalized.get(id);
          return [id, { multiplier: scores.get(id)?.multiplier ?? NO_MULTIPLIER, normalized: n ? { n_saves: n.n_saves, n_watch: n.n_watch } : null }];
        })
      );
    },

    discardSharpen: (ideaId) =>
      q.run("discard sharpen", client.from("content_sharpens").update({ status: "discarded" }).eq("user_id", userId).eq("idea_id", ideaId).in("status", ["pending", "ready"])),

    async competitorCandidate(day, now) {
      const watching = new Set((await competitors.creators()).filter((c) => c.status === "watching").map((c) => c.id));
      if (watching.size === 0) return null;
      const posts = (await competitors.recentPosts(new Date(now.getTime() - WINDOW_DAYS * DAY).toISOString())).filter((p) => watching.has(p.creator_id));
      const medians = creatorMedians(posts, now);
      let best: CompetitorCandidate | null = null;
      for (const post of posts) {
        if (post.tagged_at === null || post.briefed_at !== null || !isFresh(post.posted_at, day)) continue;
        const median = medians.get(post.creator_id);
        const multiple = multipleOf(post.views, median) ?? 0;
        if (multiple >= VIRAL_FROM && multiple > (best?.multiple ?? 0)) best = { post, username: post.username, multiple, thin: median?.thin ?? true };
      }
      return best;
    },

    markCompetitorBriefed: (postId, at) => q.run("competitor briefed", client.from("content_competitor_posts").update({ briefed_at: at }).eq("id", postId).eq("user_id", userId)),

    insertCompetitorSource: ({ post, username, multiple }, angle) =>
      q.insertedId(
        "competitor source",
        client
          .from("content_sources")
          .upsert(
            {
              user_id: userId,
              kind: "competitor",
              external_id: post.shortcode,
              url: post.url,
              title: (post.caption.trim() || `Reel by @${username}`).slice(0, 120),
              status: "mined",
              meta: { angle, username, multiple },
            },
            { onConflict: "user_id,kind,external_id" }
          )
          .select("id")
      ),

    async page(day, now) {
      const recent = new Date(now.getTime() - 7 * DAY).toISOString();
      const [todays, judged, dayRuns] = await Promise.all([
        q.rows("page", experiments().select(EXP_COLUMNS).eq("user_id", userId).eq("day", day).in("status", LIVE).order("slot", { ascending: true })),
        q.rows("page", experiments().select(EXP_COLUMNS).eq("user_id", userId).in("status", ["judged", "unjudged"]).gte("judged_at", recent).order("judged_at", { ascending: false })),
        q.rows("page", runs().select(RUN_COLUMNS).eq("user_id", userId).eq("day", day).order("created_at", { ascending: false })),
      ]);
      const exps = [...todays, ...judged];
      const ideaIds = unique(exps.map((e) => e.idea_id));
      const postIds = unique(exps.map((e) => e.post_id));
      const competitorIds = unique(exps.map((e) => e.competitor_post_id));
      // A failed lookup here leaves a brief without its links; it does not take the page down.
      const none = { data: null };
      const [ideaRows, postRows, competitorRows] = await Promise.all([
        ideaIds.length > 0 ? ideas().select("id, title, hook, outline, status").eq("user_id", userId).in("id", ideaIds) : none,
        postIds.length > 0 ? client.from("content_posts").select("id, url").eq("user_id", userId).in("id", postIds) : none,
        competitorIds.length > 0 ? client.from("content_competitor_posts").select("id, url, pushes_belief, format_note, creator_id").eq("user_id", userId).in("id", competitorIds) : none,
      ]);
      const creators = byId(competitorIds.length > 0 ? await competitors.creators() : []);
      const ideaById = byId(ideaRows.data ?? []);
      const postById = byId(postRows.data ?? []);
      const competitorById = byId(competitorRows.data ?? []);

      const view = (row: StoredExperiment): BriefView => {
        const e = toExp(row);
        const idea = ideaById.get(e.idea_id);
        const c = competitorById.get(e.competitor_post_id ?? "");
        return {
          ...e,
          idea: idea ? { ...idea, outline: fromJson(idea.outline) } : null,
          post: postById.get(e.post_id ?? "") ?? null,
          competitor: c
            ? {
                username: creators.get(c.creator_id)?.username ?? "",
                url: c.url,
                multiple: Number(e.recipe.competitor_multiple ?? 0),
                thin: e.recipe.competitor_thin === "yes",
                pushes_belief: c.pushes_belief,
                format_note: c.format_note,
              }
            : null,
        };
      };

      const staleBefore = now.getTime() - STALE_RUN_MINUTES * MINUTE;
      const runList = dayRuns.map((r): RunRow => (r.status === "pending" && new Date(r.created_at).getTime() < staleBefore ? { ...r, status: "failed", error: "Timed out" } : r));
      const onDemand = runList.filter(isOnDemand);
      const { ev } = await evidence(now);
      const queued = await loadQueued(client, userId);

      return {
        day,
        briefs: todays.map(view),
        cronRun: runList.find((r) => r.kind === "cron") ?? null,
        pendingRuns: onDemand.filter((r) => r.status === "pending"),
        failedRuns: onDemand.filter((r) => r.status === "failed"),
        verdicts: judged.map(view),
        tally: tallyRows(ev),
        youtube: queued.filter((i) => i.format === "youtube").slice(0, 2).map(({ id, title }) => ({ id, title })),
      };
    },
  };
}
