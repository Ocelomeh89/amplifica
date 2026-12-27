import type { Json } from "@/shared/supabase/database.types";
import { queries, toJson, type Client } from "../db";
import { DAY } from "../job";
import { buildCreatorsPage, type CompetitorPostRow, type CompetitorsDb, type CreatorRow, type CreatorsPage } from "./competitors";
import { fromJson } from "@/shared/guards";

const CREATOR_COLUMNS = "id, username, status, last_pulled_at, last_pull_status";
const RUN_COLUMNS = "id, apify_run_id, usernames, status, error, started_at, finished_at, cost_usd, items";
const POST_COLUMNS =
  "id, creator_id, shortcode, url, posted_at, caption, views, likes, comments, duration_seconds, thumbnail_url, hook_type, onscreen_text, cover_face, cover_text, cover_number, cta_type, post_style, message, hook_text, tag_confidence, pushes_belief, format_note, tagged_at, briefed_at";

type StoredPost = Omit<CompetitorPostRow, "username" | "tag_confidence"> & { tag_confidence: Json };

function withUsernames(rows: StoredPost[], creators: CreatorRow[]): CompetitorPostRow[] {
  const names = new Map(creators.map((c) => [c.id, c.username]));
  return rows.map((r) => ({ ...r, username: names.get(r.creator_id) ?? "", tag_confidence: fromJson<Record<string, number> | null>(r.tag_confidence) ?? {} }));
}

/** Every query filters by the owner: the cron runs with the admin client, which bypasses RLS. */
export function supabaseCompetitorsDb(client: Client, userId: string): CompetitorsDb & { creatorsPage(now: Date): Promise<CreatorsPage> } {
  const q = queries("competitors");
  const creators = () => client.from("content_creators");
  const posts = () => client.from("content_competitor_posts");
  const runs = () => client.from("content_competitor_runs");

  const db: CompetitorsDb = {
    creators: () => q.rows("creators", creators().select(CREATOR_COLUMNS).eq("user_id", userId).order("username")),

    upsertCreator: (username) =>
      q.run("add creator", creators().upsert({ user_id: userId, platform: "instagram", username, status: "watching" }, { onConflict: "user_id,platform,username" })),

    removeCreator: (id) => q.run("remove creator", creators().update({ status: "removed" }).eq("id", id).eq("user_id", userId)),

    async setCreatorPull(ids, at, status) {
      if (ids.length === 0) return;
      await q.run("creator pull", creators().update({ ...(at !== null && { last_pulled_at: at }), last_pull_status: status }).eq("user_id", userId).in("id", ids));
    },

    latestRun: () => q.first("latest run", runs().select(RUN_COLUMNS).eq("user_id", userId).order("started_at", { ascending: false }).limit(1)),
    pendingRuns: () => q.rows("pending runs", runs().select(RUN_COLUMNS).eq("user_id", userId).eq("status", "pending").order("started_at")),
    insertRun: (apifyRunId, startedAt, usernames) =>
      q.insertedId("insert run", runs().insert({ user_id: userId, apify_run_id: apifyRunId, started_at: startedAt, usernames }).select("id")),
    updateRun: (id, patch) => q.run("update run", runs().update(patch).eq("id", id).eq("user_id", userId)),

    async upsertPosts(rows, pulledAt) {
      const payload = rows.map(({ username: _username, ...p }) => ({ ...p, user_id: userId, pulled_at: pulledAt }));
      return (await q.rows("upsert posts", posts().upsert(payload, { onConflict: "user_id,shortcode" }).select("id"))).length;
    },

    postsForMedians: (since) => q.rows("medians", posts().select("creator_id, posted_at, views").eq("user_id", userId).gte("posted_at", since)),

    async untaggedRecent(since) {
      const watching = await q.rows("watching", creators().select(CREATOR_COLUMNS).eq("user_id", userId).eq("status", "watching"));
      if (watching.length === 0) return [];
      const ids = watching.map((c) => c.id);
      const rows = await q.rows("untagged", posts().select(POST_COLUMNS).eq("user_id", userId).in("creator_id", ids).is("tagged_at", null).gte("posted_at", since));
      return withUsernames(rows, watching);
    },

    saveTags: (postId, tags, at) =>
      q.run("save tags", posts().update({ ...tags, tag_confidence: toJson(tags.tag_confidence), tagged_at: at }).eq("id", postId).eq("user_id", userId)),

    async recentPosts(since) {
      const [all, rows] = await Promise.all([db.creators(), q.rows("recent posts", posts().select(POST_COLUMNS).eq("user_id", userId).gte("posted_at", since))]);
      return withUsernames(rows, all);
    },
  };

  return {
    ...db,
    async creatorsPage(now) {
      const since = new Date(now.getTime() - 90 * DAY).toISOString();
      const [all, recent, lastRun] = await Promise.all([db.creators(), db.recentPosts(since), db.latestRun()]);
      return buildCreatorsPage(all, recent, lastRun, now);
    },
  };
}
