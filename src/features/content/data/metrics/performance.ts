import "server-only";

import type { Json } from "@/shared/supabase/database.types";
import { pickSnapshots } from "@/features/content/engine/snapshots";
import type { PostForMath } from "@/features/content/engine/normalize";
import type { SeriesPoint } from "@/features/content/engine/baseline";
import type { PostTags } from "@/features/content/engine/tags";
import { type Client } from "../db";
import { fromJson } from "@/shared/guards";

export type PostRowForView = PostForMath & PostTags & {
  url: string;
  caption: string;
  idea_id: string | null;
  latest_at: string | null;
  thumbnail_url: string;
  /** A Trial Reel test post. Left out of every baseline, review list and winner unless asked for. */
  is_test: boolean;
  /** Every snapshot's views, oldest first. Server-only: strip before passing to a client component. */
  series: SeriesPoint[];
};

/** PostgREST caps one response at 1,000 rows, so the snapshot table is read in pages. */
export const SNAPSHOT_PAGE = 1000;

const POST_COLUMNS =
  "id, platform, account, format, media_type, thumbnail_url, pillar, hook_type, hook_used, caption, url, idea_id, posted_at, onscreen_text, message, topic, cta_type, post_style, cover_face, cover_text, cover_number, hook_spoken, hook_onscreen, tag_confidence, tag_locks, tagged_at, is_test";

export async function loadSnapshotRows(
  supabase: Client,
  userId: string,
  postIds: string[],
  /** `before` reads the world as of an instant: snapshots captured at or after it are not loaded. */
  opts: { before?: Date } = {}
): Promise<{ post_id: string; captured_at: string; metrics: Json }[]> {
  const out: { post_id: string; captured_at: string; metrics: Json }[] = [];
  for (let from = 0; ; from += SNAPSHOT_PAGE) {
    const all = supabase.from("content_metrics").select("post_id, captured_at, metrics").eq("user_id", userId).in("post_id", postIds);
    const { data, error } = await (opts.before ? all.lt("captured_at", opts.before.toISOString()) : all)
      // Every cron run stamps one captured_at on ~100 rows; without a unique tiebreaker a page boundary can skip or repeat rows.
      .order("captured_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + SNAPSHOT_PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...data);
    if (data.length < SNAPSHOT_PAGE) return out;
  }
}

const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** One post's readings; rows arrive oldest first. */
function pointOf(row: { captured_at: string; metrics: Json }): SeriesPoint {
  const m = fromJson<{ views?: unknown; saves?: unknown; shares?: unknown } | null>(row.metrics) ?? {};
  return { at: row.captured_at, views: finite(m.views), saves: finite(m.saves), shares: finite(m.shares) };
}

/**
 * Every post with its first and latest snapshot. Posts without a snapshot yet have empty metrics.
 * `opts.before` reads the world as of an instant: later posts and later snapshots are not loaded (the weekly review).
 * Trial Reel test posts reach non-followers only, so their numbers are not comparable: they are left out unless `includeTests`.
 */
export async function loadPostsForMath(supabase: Client, userId: string, opts: { before?: Date; includeTests?: boolean } = {}): Promise<PostRowForView[]> {
  const mine = supabase.from("content_posts").select(POST_COLUMNS).eq("user_id", userId);
  const wanted = opts.includeTests ? mine : mine.eq("is_test", false);
  const { data: posts, error } = await (opts.before ? wanted.lt("posted_at", opts.before.toISOString()) : wanted).order("posted_at", { ascending: false });
  if (error) throw new Error(error.message);
  if (posts.length === 0) return [];

  const metrics = await loadSnapshotRows(supabase, userId, posts.map((p) => p.id), opts);
  const snaps = pickSnapshots(metrics);
  const seriesOf = new Map<string, SeriesPoint[]>(posts.map((p) => [p.id, []]));
  for (const m of metrics) seriesOf.get(m.post_id)?.push(pointOf(m));

  return posts.map((p) => {
    const s = snaps.get(p.id);
    return {
      ...p,
      tag_confidence: fromJson<Record<string, number> | null>(p.tag_confidence) ?? {},
      series: seriesOf.get(p.id) ?? [],
      metrics: s?.latest ?? {},
      first: s && s.first_at !== s.latest_at ? s.first : null,
      latest_at: s?.latest_at ?? null,
    };
  });
}
