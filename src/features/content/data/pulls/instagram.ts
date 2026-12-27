import type { Format, MediaType, MetricSnapshot } from "@/features/content/engine/types";
import { externalIdFromUrl } from "@/features/content/engine/posts";
import { WINDOW_DAYS } from "@/features/content/engine/baseline";
import type { Pull, PulledComment, PulledPost } from "./types";
import { messageOf } from "@/shared/guards";
import { readJson } from "../db";

// Instagram Graph API through Composio's REST API, using the existing
// `instagram_schism-beano` connected account. Tool slugs and shapes were
// recorded with `composio execute <slug> --get-schema` on 2026-09-21.

export type ComposioEnv = { apiKey?: string; connectionId?: string; userId?: string };

/** The user id the connected account was linked under (Composio requires it beside the account id). */
export const DEFAULT_COMPOSIO_USER_ID = "amplifica-owner";

export type IgMedia = {
  id: string;
  username?: string;
  caption?: string | null;
  media_type: string;
  media_product_type?: string;
  permalink: string;
  timestamp: string;
  like_count?: number | null;
  comments_count?: number | null;
  media_url?: string | null;
  thumbnail_url?: string | null;
};
type MediaPage = { data: IgMedia[]; paging?: { cursors?: { after?: string } } };
export type InsightRow = { name: string; values?: { value: number }[] };
type IgComment = { id: string; text?: string; timestamp: string; username?: string; from?: { id?: string; username?: string } };

const BASE = "https://backend.composio.dev/api/v3.1/tools/execute";

export async function composioExecute<T>(
  slug: string,
  args: Record<string, unknown>,
  env: Required<ComposioEnv>,
  fetchImpl: typeof fetch = fetch
): Promise<T> {
  const res = await fetchImpl(`${BASE}/${slug}`, {
    method: "POST",
    headers: { "x-api-key": env.apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ connected_account_id: env.connectionId, user_id: env.userId, arguments: args }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`composio ${slug}: HTTP ${res.status}`);
  const body = await readJson<{ successful: boolean; data: T; error: string | null }>(res);
  if (!body.successful) throw new Error(`composio ${slug}: ${body.error ?? "failed"}`);
  return body.data;
}

export function igFormat(m: IgMedia): Format | "" {
  if (m.media_product_type === "REELS") return "reel";
  if (m.media_product_type === "STORY") return "story";
  return "";
}

export function igMediaType(m: IgMedia): MediaType | "" {
  if (m.media_product_type === "REELS") return "reel";
  if (m.media_product_type === "STORY") return "story";
  if (m.media_type === "IMAGE") return "image";
  if (m.media_type === "CAROUSEL_ALBUM") return "carousel";
  if (m.media_type === "VIDEO") return "video";
  return "";
}

const UNIVERSAL = ["views", "reach", "saved", "likes", "comments", "shares"];
export function insightMetricsFor(productType: string | undefined): string[] {
  return productType === "REELS" ? [...UNIVERSAL, "ig_reels_avg_watch_time"] : UNIVERSAL;
}

export function mapInsights(rows: InsightRow[]): MetricSnapshot {
  const get = (name: string): number | null => {
    const v = rows.find((r) => r.name === name)?.values?.[0]?.value;
    return typeof v === "number" ? v : null;
  };
  const out: MetricSnapshot = {
    views: get("views"),
    reach: get("reach"),
    likes: get("likes"),
    comments: get("comments"),
    saves: get("saved"),
    shares: get("shares"),
  };
  const watchMs = get("ig_reels_avg_watch_time");
  if (watchMs != null) out.avg_watch_time_s = watchMs / 1000;
  return out;
}

export function mapIgMedia(m: IgMedia, insights: InsightRow[] | null, comments: IgComment[]): PulledPost {
  const metrics: MetricSnapshot = insights
    ? mapInsights(insights)
    : { likes: m.like_count ?? null, comments: m.comments_count ?? null };
  return {
    platform: "instagram",
    account: m.username ?? "",
    external_id: externalIdFromUrl(m.permalink, "instagram"),
    url: m.permalink,
    format: igFormat(m),
    media_type: igMediaType(m),
    thumbnail_url: m.thumbnail_url ?? m.media_url ?? "",
    posted_at: new Date(m.timestamp).toISOString(),
    caption: m.caption ?? "",
    metrics,
    comments: comments.map(
      (c): PulledComment => ({
        external_id: c.id,
        author: c.from?.username ?? c.username ?? "",
        text: c.text ?? "",
        occurred_at: new Date(c.timestamp).toISOString(),
      })
    ),
  };
}

const MEDIA_FIELDS = "id,username,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count,media_url,thumbnail_url";
/** Safety cap on one run; the 90-day window normally stops paging first. */
export const MAX_ITEMS = 400;
const CONCURRENCY = 4;

/** The account's media from the last WINDOW_DAYS days, newest first, as far as MAX_ITEMS allows. Throws on a Composio failure. */
export async function listIgMedia(env: Required<ComposioEnv>, fetchImpl: typeof fetch = fetch, now: Date = new Date()): Promise<IgMedia[]> {
  const media: IgMedia[] = [];
  let after: string | undefined;
  const cutoff = now.getTime() - WINDOW_DAYS * 86_400_000;
  while (media.length < MAX_ITEMS) {
    const page = await composioExecute<MediaPage>(
      "INSTAGRAM_GET_IG_USER_MEDIA",
      { ig_user_id: "me", limit: 50, fields: MEDIA_FIELDS, ...(after ? { after } : {}) },
      env,
      fetchImpl
    );
    media.push(...page.data.filter((m) => new Date(m.timestamp).getTime() >= cutoff));
    const oldest = page.data.length ? Math.min(...page.data.map((m) => new Date(m.timestamp).getTime())) : Infinity;
    if (oldest < cutoff) break;
    after = page.paging?.cursors?.after;
    if (!after || page.data.length === 0) break;
  }
  return media;
}

export type FollowerReading = { account: string; followers: number };

/** The account and its total follower count (INSTAGRAM_GET_USER_INFO, recorded 2026-11-13). Null when the env is unset or no name or count came back; throws on a Composio failure. */
export async function pullIgFollowers(env: ComposioEnv, fetchImpl: typeof fetch = fetch): Promise<FollowerReading | null> {
  if (!env.apiKey || !env.connectionId) return null;
  const full: Required<ComposioEnv> = { apiKey: env.apiKey, connectionId: env.connectionId, userId: env.userId ?? DEFAULT_COMPOSIO_USER_ID };
  const info = await composioExecute<{ username?: unknown; followers_count?: unknown } | null>("INSTAGRAM_GET_USER_INFO", { ig_user_id: "me", fields: "username,followers_count" }, full, fetchImpl);
  const n = info?.followers_count;
  if (typeof info?.username !== "string" || typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
  return { account: info.username, followers: n };
}

export async function pullInstagram(env: ComposioEnv, fetchImpl: typeof fetch = fetch, now: Date = new Date()): Promise<Pull> {
  if (!env.apiKey || !env.connectionId) {
    console.warn("instagram: COMPOSIO_API_KEY / COMPOSIO_IG_CONNECTION_ID not set; skipping pull");
    return { posts: [], errors: ["instagram: COMPOSIO_API_KEY / COMPOSIO_IG_CONNECTION_ID not set"] };
  }
  const full: Required<ComposioEnv> = { apiKey: env.apiKey, connectionId: env.connectionId, userId: env.userId ?? DEFAULT_COMPOSIO_USER_ID };
  const errors: string[] = [];
  let media: IgMedia[];
  try {
    media = await listIgMedia(full, fetchImpl, now);
  } catch (e) {
    return { posts: [], errors: [`instagram: media list failed: ${messageOf(e)}`] };
  }

  const posts: PulledPost[] = [];
  for (let i = 0; i < media.length; i += CONCURRENCY) {
    const batch = media.slice(i, i + CONCURRENCY);
    const settled = await Promise.all(
      batch.map(async (m) => {
        let insights: InsightRow[] | null = null;
        let comments: IgComment[] = [];
        try {
          const r = await composioExecute<{ data: InsightRow[] }>(
            "INSTAGRAM_GET_IG_MEDIA_INSIGHTS",
            { ig_media_id: m.id, metric: insightMetricsFor(m.media_product_type) },
            full,
            fetchImpl
          );
          insights = r.data;
        } catch (e) {
          console.error(`instagram: insights for ${m.id} failed`, e);
          errors.push(`instagram: insights ${m.id}: ${messageOf(e)}`);
        }
        try {
          const r = await composioExecute<{ data: IgComment[] }>(
            "INSTAGRAM_GET_IG_MEDIA_COMMENTS",
            { ig_media_id: m.id, limit: 50, fields: "id,text,username,timestamp,from" },
            full,
            fetchImpl
          );
          comments = r.data;
        } catch (e) {
          console.error(`instagram: comments for ${m.id} failed`, e);
          errors.push(`instagram: comments ${m.id}: ${messageOf(e)}`);
        }
        return mapIgMedia(m, insights, comments);
      })
    );
    posts.push(...settled);
  }
  return { posts, errors };
}
