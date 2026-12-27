import type { z } from "zod";
import { POST_TAG_NAMES, tagBodySchema, type PostTagName, type PostTags } from "@/features/content/engine/tags";
import { resolveTopic, type Topic } from "../topics";
import { WINDOW_DAYS } from "@/features/content/engine/baseline";

// What the tagging routine reads and writes, and what the Performance page's
// correction form writes. The endpoints and the Server Action are thin wrappers;
// the logic is here over a TagsDb interface so it is tested without Supabase.

export const QUEUE_DEFAULT = 10;
export const QUEUE_MAX = 25;
/** Stories vanish after a day, so they are never queued. A plain video is tagged like a Reel. */
export const TAGGABLE_MEDIA = ["reel", "video", "carousel", "image"] as const;

export type Result = { status: number; body: unknown };

export type QueueRow = {
  id: string;
  external_id: string;
  url: string;
  media_type: string;
  posted_at: string;
  caption: string;
  hook_used: string;
  thumbnail_url: string;
  tag_locks: string[];
  /** Current values of the locked tag fields: a post corrected before its first run is still queued. */
  locked: Partial<PostTags>;
};
export type QueuePost = QueueRow & { media_url: string };

export type StoredTags = {
  tag_locks: string[];
  tag_confidence: Record<string, number>;
  values: Partial<PostTags>;
  /** Changes whenever the row does (updated_at). Writes that depend on the locks pass it back. */
  version: string;
};

export interface TagsDb {
  /** The owner's topic list: the queue hands it to the routine, and storeTags resolves a post's topic against it. */
  topics(): Promise<Topic[]>;
  /** Insert-ignore. */
  addTopic(t: Topic): Promise<void>;
  /** Owner's Instagram posts with tagged_at null, in the window, taggable media, newest first; plus how many such posts exist. */
  untagged(limit: number, since: Date): Promise<{ posts: QueueRow[]; total: number }>;
  /** Only the owner's Instagram posts appear in the map. */
  locksFor(ids: string[]): Promise<Map<string, StoredTags>>;
  /** With ifVersion, writes only if the row is still at that version and returns whether it did. */
  writeTags(id: string, patch: Partial<PostTags>, ifVersion?: string): Promise<boolean>;
}

/** Shortcode to a fresh video or image URL. Instagram's CDN links expire, so this is asked at request time. */
export type MediaUrlLookup = (shortcodes: string[]) => Promise<Map<string, string>>;

const isTagName = (k: string): k is PostTagName => (POST_TAG_NAMES as readonly string[]).includes(k);

export function pickLocked(values: Partial<PostTags>, locks: string[]): Partial<PostTags> {
  const out: Record<string, unknown> = {};
  for (const k of locks) if (isTagName(k) && values[k] !== undefined) out[k] = values[k];
  return out as Partial<PostTags>;
}

export async function getTagQueue(db: TagsDb, lookup: MediaUrlLookup, rawLimit: string | null, now: Date): Promise<Result> {
  let limit = QUEUE_DEFAULT;
  if (rawLimit !== null) {
    const n = Number(rawLimit);
    if (!Number.isInteger(n) || n < 1) return { status: 400, body: { error: "limit must be a positive integer" } };
    limit = Math.min(n, QUEUE_MAX);
  }
  const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000);
  const [{ posts, total }, topics] = await Promise.all([db.untagged(limit, since), db.topics()]);
  let urls = new Map<string, string>();
  if (posts.length > 0) {
    try {
      urls = await lookup(posts.map((p) => p.external_id));
    } catch (e) {
      // The routine still tags from the cover and caption.
      console.error("tag queue: media url lookup failed", e);
    }
  }
  const out: QueuePost[] = posts.map((p) => ({ ...p, media_url: urls.get(p.external_id) ?? "" }));
  return { status: 200, body: { posts: out, remaining: Math.max(0, total - posts.length), topics } };
}

type SentPost = z.infer<typeof tagBodySchema>["posts"][number];
type TopicChoice = { slug: string } | { skip: string } | null;

/** The topic a post was sent, judged against its pillar: the message in this body, or the locked one stored. A proposed topic joins the list. */
async function chooseTopic(db: TagsDb, topics: Topic[], { topic, topic_label, message }: SentPost, stored: StoredTags): Promise<TopicChoice> {
  if (!topic && !topic_label) return null;
  const pillar = stored.tag_locks.includes("message") ? stored.values.message : (message ?? stored.values.message);
  const choice = resolveTopic(topics, { topic, topic_label, pillar: pillar ?? "" });
  if ("slug" in choice && choice.add) {
    await db.addTopic(choice.add);
    topics.push(choice.add);
  }
  return choice;
}

/**
 * Writes with `write` until the row is still at the version it was read at: the lock list can change under us (Miguel
 * corrects a tag while the routine runs). One re-read and retry on a miss.
 */
async function writeUnchanged(db: TagsDb, id: string, first: StoredTags | undefined, write: (stored: StoredTags) => Partial<PostTags>): Promise<{ stored: StoredTags } | { error: "not_found" | "conflict" }> {
  let stored = first;
  for (let attempt = 0; attempt < 2 && stored; attempt++) {
    if (await db.writeTags(id, write(stored), stored.version)) return { stored };
    stored = (await db.locksFor([id])).get(id);
  }
  return { error: stored ? "conflict" : "not_found" };
}

async function storePostTags(db: TagsDb, topics: Topic[], post: SentPost, first: StoredTags | undefined, now: Date) {
  const { id, tag_confidence, topic: _topic, topic_label: _label, ...sent } = post;
  if (!first) return { id, error: "not_found" };
  const choice = await chooseTopic(db, topics, post, first);
  const fields = Object.entries({ ...sent, ...(choice && "slug" in choice && { topic: choice.slug }) }).filter(([, v]) => v !== undefined);
  const names = fields.map(([k]) => k);
  const result = await writeUnchanged(db, id, first, ({ tag_locks, tag_confidence: before }) => {
    const isOpen = ([k]: [string, unknown]) => !tag_locks.includes(k) && (k !== "topic" || names.includes("topic"));
    const confidence = Object.entries(tag_confidence ?? {}).filter((entry): entry is [string, number] => entry[1] !== undefined && isOpen(entry));
    return { ...Object.fromEntries(fields.filter(isOpen)), tag_confidence: { ...before, ...Object.fromEntries(confidence) }, tagged_at: now.toISOString() };
  });
  if ("error" in result) return { id, error: result.error };
  const isLocked = (k: string) => result.stored.tag_locks.includes(k);
  return { id, written: names.filter((k) => !isLocked(k)), skipped_locked: names.filter(isLocked), ...(choice && "skip" in choice && { topic_skipped: choice.skip }) };
}

export async function storeTags(db: TagsDb, input: unknown, now: Date): Promise<Result> {
  const parsed = tagBodySchema.safeParse(input);
  if (!parsed.success) return { status: 400, body: { error: "invalid_body", issues: parsed.error.issues } };
  const { posts } = parsed.data;
  const stored = await db.locksFor(posts.map((p) => p.id));
  // The topic list is read once, and a proposed topic joins it so a later post in the batch reuses it.
  const topics = posts.some((p) => p.topic || p.topic_label) ? await db.topics() : [];
  const results = [];
  for (const post of posts) results.push(await storePostTags(db, topics, post, stored.get(post.id), now));
  return { status: 200, body: { results } };
}

/** Miguel's correction: write the fields, lock each tag at confidence 1. Hook text is written but not locked. */
export async function correctTags(db: TagsDb, id: string, patch: Partial<PostTags>): Promise<{ error: string | null }> {
  const names = Object.keys(patch).filter(isTagName);
  const locked = Object.fromEntries(names.map((n) => [n, 1]));
  const result = await writeUnchanged(db, id, (await db.locksFor([id])).get(id), (stored) => ({
    ...patch,
    tag_locks: [...new Set([...stored.tag_locks, ...names])],
    tag_confidence: { ...stored.tag_confidence, ...locked },
  }));
  if (!("error" in result)) return { error: null };
  return { error: result.error === "conflict" ? "The post changed while saving. Try again." : "Post not found." };
}
