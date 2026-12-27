import type { MetricSnapshot, Platform } from "@/features/content/engine/types";
import type { Pull } from "../pulls/types";
import { keysOf, messageOf } from "@/shared/guards";

// Storing a pull, behind an interface like ingest.ts so the logic is tested
// without Supabase. Idempotent by construction: posts and comments are
// insert-ignore, snapshots are append-only.

export type PostRow = { user_id: string; platform: Platform; account: string; external_id: string; url: string; format: string; posted_at: string; caption: string };
export type PostKey = { id: string; platform: Platform; external_id: string };
export type SnapshotRow = { user_id: string; post_id: string; captured_at: string; metrics: MetricSnapshot };
export type CommentRow = {
  user_id: string;
  kind: "comment";
  external_id: string;
  title: string;
  url: string;
  occurred_at: string;
  status: "allowed";
  meta: { post_id: string; platform: Platform; author: string; text: string; replied: boolean };
};

export interface MetricsDb {
  /** Insert-ignore on (user_id, platform, external_id); returns ids for every key, new or existing. */
  upsertPosts(rows: PostRow[]): Promise<PostKey[]>;
  /** Refreshes account, media_type and thumbnail_url on existing posts, nothing else. Never throws; returns the rows updated. */
  updatePostMedia(rows: { id: string; account?: string; media_type?: string; thumbnail_url?: string }[]): Promise<number>;
  insertSnapshots(rows: SnapshotRow[]): Promise<number>;
  /** Insert-ignore on (user_id, kind, external_id). */
  upsertComments(rows: CommentRow[]): Promise<number>;
}

export type StoreCounts = { posts: number; snapshots: number; comments: number; media: number };

export async function storePull(db: MetricsDb, userId: string, pull: Pull, capturedAt: string): Promise<StoreCounts> {
  if (pull.posts.length === 0) return { posts: 0, snapshots: 0, comments: 0, media: 0 };
  const keys = await db.upsertPosts(
    pull.posts.map((p) => ({
      user_id: userId,
      platform: p.platform,
      account: p.account,
      external_id: p.external_id,
      url: p.url,
      format: p.format,
      posted_at: p.posted_at,
      caption: p.caption,
    }))
  );
  const idOf = new Map(keys.map((k) => [`${k.platform}:${k.external_id}`, k.id]));

  const mediaRows = pull.posts.flatMap((p) => {
    const id = idOf.get(`${p.platform}:${p.external_id}`);
    if (!id || (p.account === "" && p.media_type === "" && p.thumbnail_url === "")) return [];
    // Only non-empty fields: an unrecognised type or a missing thumbnail must not blank what is stored.
    return [{ id, ...(p.account !== "" ? { account: p.account } : {}), ...(p.media_type !== "" ? { media_type: p.media_type } : {}), ...(p.thumbnail_url !== "" ? { thumbnail_url: p.thumbnail_url } : {}) }];
  });
  const media = mediaRows.length ? await db.updatePostMedia(mediaRows) : 0;

  const snapshots: SnapshotRow[] = [];
  const comments: CommentRow[] = [];
  for (const p of pull.posts) {
    const post_id = idOf.get(`${p.platform}:${p.external_id}`);
    if (!post_id) continue;
    snapshots.push({ user_id: userId, post_id, captured_at: capturedAt, metrics: p.metrics });
    for (const c of p.comments) {
      comments.push({
        user_id: userId,
        kind: "comment",
        external_id: `${p.platform}:${c.external_id}`,
        title: `${c.author}: ${c.text}`.slice(0, 200),
        url: p.url,
        occurred_at: c.occurred_at,
        status: "allowed",
        meta: { post_id, platform: p.platform, author: c.author, text: c.text, replied: false },
      });
    }
  }
  const snapshotCount = snapshots.length ? await db.insertSnapshots(snapshots) : 0;
  const commentCount = comments.length ? await db.upsertComments(comments) : 0;
  return { posts: snapshots.length, snapshots: snapshotCount, comments: commentCount, media };
}

export type CronPlatform = "instagram" | "youtube" | "beehiiv";
export type CronReport = { ok: boolean; captured_at: string; platforms: Partial<Record<CronPlatform, StoreCounts & { errors: string[] }>> };

/** Every pull runs; one platform's failure is reported, not propagated (spec "Error handling"). */
export async function runMetricsCron(input: {
  db: MetricsDb;
  userId: string;
  now: Date;
  pulls: Partial<Record<CronPlatform, () => Promise<Pull>>>;
}): Promise<CronReport> {
  const captured_at = input.now.toISOString();
  const platforms: CronReport["platforms"] = {};
  let failures = 0;
  const keys = keysOf(input.pulls);
  for (const platform of keys) {
    const pull = input.pulls[platform];
    if (!pull) continue;
    try {
      const result = await pull();
      const counts = await storePull(input.db, input.userId, result, captured_at);
      platforms[platform] = { ...counts, errors: result.errors };
      // Zero posts plus an error is a dead credential (e.g. an unset API
      // key); zero posts with no error is just an empty account, and posts
      // alongside a handful of per-item errors (comments disabled on a few
      // videos) is still a success.
      if (counts.posts === 0 && result.errors.length > 0) failures += 1;
    } catch (e) {
      console.error(`content metrics: ${platform} failed`, e);
      platforms[platform] = { posts: 0, snapshots: 0, comments: 0, media: 0, errors: [`${platform}: ${messageOf(e)}`] };
      failures += 1;
    }
  }
  return { ok: failures < keys.length, captured_at, platforms };
}
