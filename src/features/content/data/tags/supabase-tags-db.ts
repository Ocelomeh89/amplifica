import { PILLAR_SLUGS } from "@/features/content/engine/brand";
import { externalIdFromUrl } from "@/features/content/engine/posts";
import type { PostTags } from "@/features/content/engine/tags";
import { queries, type Client } from "../db";
import { DEFAULT_COMPOSIO_USER_ID, listIgMedia, type ComposioEnv } from "../pulls/instagram";
import { topicsDb } from "../topics";
import { TAGGABLE_MEDIA, pickLocked, type MediaUrlLookup, type QueueRow, type TagsDb } from "./tags";
import { fromJson } from "@/shared/guards";

const TAG_COLUMNS = "hook_type, onscreen_text, message, topic, cta_type, post_style, cover_face, cover_text, cover_number";
const QUEUE_COLUMNS = `id, external_id, url, media_type, posted_at, caption, hook_used, thumbnail_url, tag_locks, ${TAG_COLUMNS}` as const;

type TagValues = Omit<PostTags, "hook_spoken" | "hook_onscreen" | "tag_confidence" | "tag_locks" | "tagged_at">;
type StoredPost = Omit<QueueRow, "locked"> & TagValues;

const toQueueRow = ({ id, external_id, url, media_type, posted_at, caption, hook_used, thumbnail_url, tag_locks, ...tags }: StoredPost): QueueRow => ({
  id, external_id, url, media_type, posted_at, caption, hook_used, thumbnail_url, tag_locks, locked: pickLocked(tags, tag_locks),
});

export function supabaseTagsDb(client: Client, userId: string): TagsDb {
  const q = queries("tag");
  const topics = topicsDb(client, userId);
  const posts = () => client.from("content_posts");

  /** Instagram posts of a taggable kind in the window, with the exact count of all that match. */
  const taggable = (since: Date) =>
    posts().select(QUEUE_COLUMNS, { count: "exact" }).eq("user_id", userId).eq("platform", "instagram").gte("posted_at", since.toISOString()).in("media_type", TAGGABLE_MEDIA);

  return {
    topics: () => topics.list(),
    addTopic: (t) => topics.add(t),

    async untagged(limit, since) {
      const fresh = await taggable(since).is("tagged_at", null).order("posted_at", { ascending: false }).limit(limit);
      if (fresh.error) throw new Error(`tag queue: ${fresh.error.message}`);
      const queue = fresh.data.map(toQueueRow);
      const total = fresh.count ?? queue.length;
      if (queue.length >= limit) return { posts: queue, total };
      // A post tagged at Mark posted from a Today brief has no topic when the gate gave its idea none, and the routine would never
      // see it. Tagged posts that only lack a topic (and have a pillar to put one under) are queued after the untagged ones.
      const more = await taggable(since)
        .not("tagged_at", "is", null)
        .eq("topic", "")
        .in("message", PILLAR_SLUGS)
        .order("posted_at", { ascending: false })
        .limit(limit - queue.length);
      if (more.error) throw new Error(`tag queue topics: ${more.error.message}`);
      const have = new Set(queue.map((p) => p.id));
      const topicless = more.data.filter((r) => !r.tag_locks.includes("topic") && !have.has(r.id));
      return { posts: [...queue, ...topicless.map(toQueueRow)], total: total + (more.count ?? 0) };
    },

    async locksFor(ids) {
      if (ids.length === 0) return new Map();
      const rows = await q.rows("locks", posts().select(`id, updated_at, tag_locks, tag_confidence, ${TAG_COLUMNS}`).eq("user_id", userId).eq("platform", "instagram").in("id", ids));
      return new Map(
        rows.map(({ id, updated_at, tag_locks, tag_confidence, ...tags }) => [
          id,
          { version: updated_at, tag_locks, tag_confidence: fromJson<Record<string, number> | null>(tag_confidence) ?? {}, values: pickLocked(tags, tag_locks) },
        ])
      );
    },

    async writeTags(id, patch, ifVersion) {
      const write = posts().update(patch).eq("id", id).eq("user_id", userId);
      if (ifVersion === undefined) {
        await q.run("write", write);
        return true;
      }
      // The touch_updated_at trigger moves updated_at on every write, so a changed row misses this match.
      return q.changed("write", write.eq("updated_at", ifVersion).select("id"));
    },
  };
}

/** Looks up each post's current media URL through Composio, one media listing for the whole batch. */
export function igMediaUrlLookup(env: ComposioEnv, fetchImpl: typeof fetch = fetch, now: Date = new Date()): MediaUrlLookup {
  return async (shortcodes) => {
    if (!env.apiKey || !env.connectionId) throw new Error("COMPOSIO_API_KEY / COMPOSIO_IG_CONNECTION_ID not set");
    const full: Required<ComposioEnv> = { apiKey: env.apiKey, connectionId: env.connectionId, userId: env.userId ?? DEFAULT_COMPOSIO_USER_ID };
    const wanted = new Set(shortcodes);
    const out = new Map<string, string>();
    for (const m of await listIgMedia(full, fetchImpl, now)) {
      if (!m.media_url) continue;
      const code = externalIdFromUrl(m.permalink, "instagram");
      if (wanted.has(code)) out.set(code, m.media_url);
    }
    return out;
  };
}
