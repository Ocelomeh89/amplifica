import { randomUUID } from "node:crypto";
import type { IngestPayload } from "@/features/content/engine/schema";
import type { ContentIdeaInsert, ContentSourceInsert } from "@/shared/supabase/database.types";
import { toJson } from "./db";

/**
 * The two writes the ingest endpoint needs, as an interface so the mapping
 * logic is tested against a fake and the Supabase adapter stays a few lines.
 *
 * upsertSources must return one row per input, in any order, with the id the
 * database holds for (kind, external_id): existing rows keep their id and
 * their status, because a source Miguel already allowed must not be reset to
 * pending by tomorrow's routine re-sending it.
 */
export interface IngestDb {
  upsertSources(
    rows: ContentSourceInsert[]
  ): Promise<{ id: string; kind: string; external_id: string }[]>;
  /** Returns the written rows in any order; the caller matches by format and hook. */
  insertIdeas(rows: ContentIdeaInsert[]): Promise<{ id: string; format: string; title: string; hook: string }[]>;
  /** Set status = mined and mined_at for these keys. Only sources the payload
   *  explicitly marks with mined_at reach here, and only an `allowed` source is
   *  changed; a denied or pending one is refused and logged, because the deny
   *  decision must survive a routine mistake. */
  markMined(rows: { kind: ContentSourceInsert["kind"]; external_id: string; mined_at: string }[]): Promise<number>;
}

export async function ingestPayload(
  db: IngestDb,
  payload: IngestPayload,
  userId: string,
  newId: () => string = randomUUID,
  opts: { batch?: string } = {}
): Promise<{
  sources: { id: string; kind: string; external_id: string }[];
  ideas: { id: string; format: string; title: string; hook: string }[];
}> {
  // `run` is accepted for the routine's benefit and deliberately not stored;
  // the mined log derives from source rows.
  const sourceRows: ContentSourceInsert[] = payload.sources.map((s) => ({
    user_id: userId,
    kind: s.kind,
    external_id: s.external_id,
    title: s.title,
    url: s.url ?? null,
    occurred_at: s.occurred_at ?? null,
    status: s.status,
    meta: toJson(s.meta ?? {}),
  }));

  const written = sourceRows.length > 0 ? await db.upsertSources(sourceRows) : [];
  const idByRef = new Map(written.map((w) => [`${w.kind}:${w.external_id}`, w.id]));

  const mined = payload.sources
    .filter((s): s is typeof s & { mined_at: string } => typeof s.mined_at === "string")
    .map((s) => ({ kind: s.kind, external_id: s.external_id, mined_at: s.mined_at }));

  const chainIds = new Map<string, string>();
  const chainIdFor = (key: string | undefined) => {
    if (!key) return null;
    if (!chainIds.has(key)) chainIds.set(key, newId());
    return chainIds.get(key)!;
  };

  const ideaRows: ContentIdeaInsert[] = payload.ideas.map((i) => {
    const sourceId = i.source_ref
      ? idByRef.get(`${i.source_ref.kind}:${i.source_ref.external_id}`) ?? null
      : null;
    if (i.source_ref && sourceId === null) {
      // The schema already guarantees the ref is in the payload; this guards
      // an adapter that dropped a row.
      throw new Error(`Unresolved source_ref ${i.source_ref.kind}:${i.source_ref.external_id}`);
    }
    return {
      user_id: userId,
      source_id: sourceId,
      format: i.format,
      title: i.title,
      hook: i.hook,
      hook_alt: i.hook_alt ?? null,
      belief_attacked: i.belief_attacked,
      value_to_listener: i.value_to_listener,
      why_it_stops: i.why_it_stops,
      outline: toJson(i.outline),
      quote: i.quote,
      quote_ref: i.quote_ref,
      pillar: i.pillar,
      hook_type: i.hook_type,
      chain_id: chainIdFor(i.chain_key),
      score: i.score,
      batch_date: i.batch_date,
      // Held until the brand gate passes it to the Inbox (data/gate-sweep.ts).
      status: "gating",
      ingest_batch: opts.batch ?? null,
    };
  });

  const ideas = ideaRows.length > 0 ? await db.insertIdeas(ideaRows) : [];
  // Last, so a failed idea insert leaves a queued source queued for the next run.
  if (mined.length > 0) await db.markMined(mined);
  return { sources: written, ideas };
}
