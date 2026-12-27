import "server-only";

import { FORMATS, type Format } from "@/features/content/engine/types";
import type { ContextDb } from "./context";
import { fromJson, queries, toJson, type Client } from "./db";
import type { FoundDeps } from "./found/found";
import type { QueueDb } from "./found/found-queue";
import type { IngestDb } from "./ingest";
import type { MetricsDb } from "./metrics/metrics";
import { loadFocus } from "./shared-reads";
import { loadTopics } from "./topics";

const SOURCE_KEY = { onConflict: "user_id,kind,external_id", ignoreDuplicates: true };
const KNOWN_LIMIT = 500;
const VOICE_CHARS = 2000;
const MEDIA_WRITES_AT_ONCE = 10;
/** The oldest queued found sources read at once: their text can be 100k+ characters each. */
const QUEUE_WINDOW = 25;

const unique = <T>(list: T[]): T[] => [...new Set(list)];

/**
 * IngestDb over either a service-role client (the ingest endpoint) or the
 * owner's session client (found content, under RLS). Source upserts are
 * insert-ignore on the (user_id, kind, external_id) key so an existing row
 * keeps its status, then every key is read back to get ids for new and
 * existing rows alike.
 */
export function supabaseIngestDb(client: Client, userId: string): IngestDb {
  const q = queries("content_sources");
  const sources = () => client.from("content_sources");
  return {
    async upsertSources(rows) {
      await q.run("upsert", sources().upsert(rows, SOURCE_KEY));
      const key = (r: { kind: string; external_id: string }) => `${r.kind}:${r.external_id}`;
      const wanted = new Set(rows.map(key));
      const stored = await q.rows(
        "read",
        sources().select("id, kind, external_id").eq("user_id", userId).in("kind", unique(rows.map((r) => r.kind))).in("external_id", rows.map((r) => r.external_id))
      );
      return stored.filter((s) => wanted.has(key(s)));
    },
    insertIdeas: (rows) => queries("content_ideas").rows("insert", client.from("content_ideas").insert(rows).select("id, format, title, hook")),
    async markMined(rows) {
      let updated = 0;
      for (const { kind, external_id, mined_at } of rows) {
        const query = sources().update({ status: "mined", mined_at }).eq("user_id", userId).eq("kind", kind).eq("external_id", external_id).eq("status", "allowed").select("id");
        if (await q.changed("mark mined", query)) updated += 1;
        else console.error(`content_sources: refused to mark ${kind}:${external_id} mined — status is not allowed`);
      }
      return updated;
    },
  };
}

export function supabaseContextDb(client: Client, userId: string): ContextDb {
  const ideas = () => client.from("content_ideas");
  /** Comments are read by kind in the weekly review (PR 5), not here. */
  const notComments = <T extends string>(columns: T) => client.from("content_sources").select(columns).eq("user_id", userId).neq("kind", "comment");
  return {
    tasteRules: () =>
      queries("taste").rows("rules", client.from("content_taste_rules").select("rule, evidence_count").eq("user_id", userId).eq("active", true).order("evidence_count", { ascending: false })),
    async feedbackSince(iso) {
      const { data, error } = await ideas()
        .select("format, title, hook, status, feedback_reason")
        .eq("user_id", userId)
        .in("status", ["queued", "rejected", "posted"])
        .gte("feedback_at", iso)
        .order("feedback_at", { ascending: false });
      if (error) throw new Error(`feedback: ${error.message}`);
      return data;
    },
    async queueDepth() {
      const queued = await queries("queue").rows("depth", ideas().select("format").eq("user_id", userId).eq("status", "queued"));
      const depthOf = (f: Format) => queued.filter((i) => i.format === f).length;
      return Object.fromEntries(FORMATS.map((f) => [f, depthOf(f)])) as Record<Format, number>;
    },
    // every status: a passed idea must not come back as new.
    ideaTitlesSince: async (iso) => (await queries("idea").rows("titles", ideas().select("title").eq("user_id", userId).gte("created_at", iso))).map((i) => i.title),
    postedTitles: async () =>
      (await queries("posted").rows("titles", client.from("content_posts").select("hook_used, caption").eq("user_id", userId))).map((p) => p.hook_used || p.caption).filter(Boolean),
    sourceRules: () => queries("source").rows("rules", client.from("content_source_rules").select("kind, field, pattern").eq("user_id", userId)),
    sourceRuns: () => queries("source").rows("runs", notComments("kind, created_at").order("created_at", { ascending: false }).limit(KNOWN_LIMIT)),
    focus: (day) => loadFocus(client, userId, day),
    topics: () => loadTopics(client, userId),
    async voiceSummary() {
      const { data, error } = await client.from("content_voice").select("profile_md").eq("user_id", userId).maybeSingle();
      if (error) throw new Error(`voice: ${error.message}`);
      return data?.profile_md.slice(0, VOICE_CHARS) || null;
    },
    // 500 rows over 90 days is a ceiling, not pagination: `since` in the
    // routine never reaches back more than 7 days, so the rows that matter
    // are always within it.
    knownSources: (iso) =>
      queries("known").rows(
        "sources",
        notComments("kind, external_id, title, status, requested_at, mined_at").gte("created_at", iso).order("created_at", { ascending: false }).limit(KNOWN_LIMIT)
      ),
  };
}

/**
 * MetricsDb over the service-role client. Posts and comments are
 * insert-ignored so a hand-logged post keeps its idea link and a re-run
 * changes nothing but the snapshot it appends.
 */
export function supabaseMetricsDb(client: Client, userId: string): MetricsDb {
  const posts = () => client.from("content_posts");
  const q = queries("content_posts");
  return {
    async upsertPosts(rows) {
      await q.run("upsert", posts().upsert(rows, { onConflict: "user_id,platform,external_id", ignoreDuplicates: true }));
      const key = (r: { platform: string; external_id: string }) => `${r.platform}:${r.external_id}`;
      const wanted = new Set(rows.map(key));
      const stored = await q.rows("read", posts().select("id, platform, external_id").eq("user_id", userId).in("external_id", rows.map((r) => r.external_id)));
      return stored.filter((s) => wanted.has(key(s)));
    },
    async updatePostMedia(rows) {
      // One update per row: a partial upsert on id trips the NOT NULL checks on user_id, platform and external_id.
      const write = async ({ id, ...media }: (typeof rows)[number]): Promise<number> => {
        const { error } = await posts().update(media).eq("id", id).eq("user_id", userId);
        if (error) console.error(`content_posts media update ${id}: ${error.message}`);
        return error ? 0 : 1;
      };
      let updated = 0;
      for (let i = 0; i < rows.length; i += MEDIA_WRITES_AT_ONCE) {
        for (const n of await Promise.all(rows.slice(i, i + MEDIA_WRITES_AT_ONCE).map(write))) updated += n;
      }
      return updated;
    },
    async insertSnapshots(rows) {
      await queries("content_metrics").run("insert", client.from("content_metrics").insert(rows.map((r) => ({ ...r, metrics: toJson(r.metrics) }))));
      return rows.length;
    },
    async upsertComments(rows) {
      await queries("content_sources").run("comments upsert", client.from("content_sources").upsert(rows.map((r) => ({ ...r, meta: toJson(r.meta) })), SOURCE_KEY));
      return rows.length;
    },
  };
}

/**
 * The database and storage half of FoundDeps, over the signed-in owner's
 * client. Every query carries the user id on top of RLS; storage paths start
 * with the user id, which the bucket policies enforce.
 */
export function supabaseFoundDb(client: Client, userId: string, bucket = "content-uploads"): Pick<FoundDeps, "getSource" | "setMeta" | "storeFile" | "loadFile"> {
  const sources = () => client.from("content_sources");
  return {
    async getSource(ref) {
      const mine = sources().select("id, kind, external_id, title, url, status, meta").eq("user_id", userId);
      const { data, error } = await ("id" in ref ? mine.eq("id", ref.id) : mine.eq("kind", ref.kind).eq("external_id", ref.external_id)).maybeSingle();
      if (error) throw new Error(`content_sources read: ${error.message}`);
      return data && { ...data, meta: fromJson<Record<string, unknown> | null>(data.meta) ?? {} };
    },
    setMeta: (id, meta) => queries("content_sources").run("meta", sources().update({ meta: toJson(meta) }).eq("id", id).eq("user_id", userId)),
    async storeFile(path, bytes, mime) {
      const { error } = await client.storage.from(bucket).upload(path, bytes, { contentType: mime, upsert: true });
      if (error) throw new Error(`upload: ${error.message}`);
    },
    async loadFile(path) {
      if (!path.startsWith(`${userId}/`)) throw new Error("download: path is not in your folder");
      const { data, error } = await client.storage.from(bucket).download(path);
      if (error) throw new Error(`download: ${error.message}`);
      return new Uint8Array(await data.arrayBuffer());
    },
  };
}

/** QueueDb over the service-role client: the oldest queued found sources, plus an exact count of everything queued. */
export function supabaseFoundQueueDb(client: Client, userId: string): QueueDb {
  const q = queries("queued found");
  const sources = () => client.from("content_sources");
  return {
    async queuedFound() {
      const rows = await q.rows(
        "sources",
        sources()
          .select("id, kind, external_id, title, url, meta, created_at")
          .eq("user_id", userId)
          .in("kind", ["url", "upload"])
          .eq("status", "allowed")
          .is("mined_at", null)
          .order("created_at", { ascending: true })
          .limit(QUEUE_WINDOW)
      );
      const total = await q.count(
        "sources count",
        sources().select("id", { count: "exact", head: true }).eq("user_id", userId).in("kind", ["url", "upload"]).eq("status", "allowed").is("mined_at", null)
      );
      return { rows: rows.map((r) => ({ ...r, meta: fromJson<Record<string, unknown> | null>(r.meta) ?? {} })), total };
    },
  };
}
