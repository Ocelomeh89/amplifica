import type { Json } from "@/shared/supabase/database.types";
import { refreshClickUpTask } from "../clickup";
import { queries, toJson, type Client } from "../db";
import { loadTopics } from "../topics";
import { gateRecord, type GateOutcome } from "./brand-gate";
import type { BackfillDb } from "./gate-backfill";
import type { DigestBatch, DigestDb } from "./gate-digest";
import { MAX_GATE_ATTEMPTS, ideaPatchFrom, type GateDb, type GatingIdea } from "./gate-sweep";
import { fromJson } from "@/shared/guards";

const GATING_COLUMNS = "id, format, title, hook, belief_attacked, value_to_listener, why_it_stops, outline, gate_attempts";

type Passed = Extract<GateOutcome, { status: "passed" }>;

const withOutline = <T extends { outline: Json }>(r: T) => ({ ...r, outline: fromJson<GatingIdea["outline"]>(r.outline) });

/** The gate's text and record for an idea that passed; the text only when the gate rewrote it. */
function passPatch(idea: GatingIdea, o: Passed) {
  const { outline, ...text } = ideaPatchFrom(idea, o.fields);
  return {
    ...(o.rewritten && { ...text, outline: toJson(outline), gate_original: toJson(o.original) }),
    pillar: o.result.pillar ?? "",
    gate: toJson(gateRecord(o.result, o.rewritten, new Date())),
  };
}

/**
 * The brand gate's reads and writes. Every query filters by the owner: the sweep runs with the
 * admin client, which bypasses RLS. Every outcome write is conditional on status = 'gating', so an
 * idea is released at most once.
 */
export function supabaseGateDb(client: Client, userId: string): GateDb {
  const q = queries("brand gate");
  const ideas = () => client.from("content_ideas");

  return {
    topics: () => loadTopics(client, userId),

    async gatingIdeas(limit, ids) {
      const gating = ideas().select(GATING_COLUMNS).eq("user_id", userId).eq("status", "gating");
      const wanted = ids ? gating.in("id", ids) : gating;
      return (await q.rows("gating ideas", wanted.order("gate_attempts").order("created_at").limit(limit))).map(withOutline);
    },

    applyPass: (id, o, idea) =>
      q.run(
        "pass",
        ideas()
          .update({ ...passPatch(idea, o), status: "inbox", ...(o.result.topic && { topic: o.result.topic }) })
          .eq("id", id)
          .eq("user_id", userId)
          .eq("status", "gating")
      ),

    applyFail: (id, o) =>
      q.run("fail", ideas().update({ status: "gate_failed", gate: toJson(gateRecord(o.result, false, new Date(), "gating")) }).eq("id", id).eq("user_id", userId).eq("status", "gating")),

    async bumpAttempt(idea, reason) {
      await q.run(
        "attempts",
        ideas().update({ gate_attempts: idea.gate_attempts + 1 }).eq("id", idea.id).eq("user_id", userId).eq("status", "gating").eq("gate_attempts", idea.gate_attempts)
      );
      console.error("brand gate: check failed, will retry", idea.id, reason);
    },

    giveUp(idea, reason) {
      const record = gateRecord({ verdict: "fail", reader: null, pillar: null, amplifica_pillar: null, failed: [] }, false, new Date(), "gating");
      const gate = toJson({ ...record, error: `The brand check could not run (${MAX_GATE_ATTEMPTS} tries): ${reason}` });
      return q.run("give up", ideas().update({ status: "gate_failed", gate, gate_attempts: idea.gate_attempts + 1 }).eq("id", idea.id).eq("user_id", userId).eq("status", "gating"));
    },
  };
}

/** Undigested ingest batches for the ClickUp digest. Every query filters by the owner. */
export function supabaseDigestDb(client: Client, userId: string): DigestDb {
  const q = queries("brand gate");
  return {
    async openBatches() {
      const rows = await q.rows(
        "digest",
        client.from("content_ideas").select("id, format, hook, status, ingest_batch, source_id").eq("user_id", userId).not("ingest_batch", "is", null).is("digest_posted_at", null)
      );
      const sourceIds = [...new Set(rows.flatMap((r) => r.source_id ?? []))];
      const sources = sourceIds.length > 0 ? await q.rows("digest sources", client.from("content_sources").select("id, kind").eq("user_id", userId).in("id", sourceIds)) : [];
      const kinds = new Map(sources.map((s) => [s.id, s.kind]));
      const batches = new Map<string, DigestBatch>();
      for (const { ingest_batch, source_id, ...idea } of rows) {
        const batch = ingest_batch ?? "";
        const digest = batches.get(batch) ?? { batch, ideas: [] };
        digest.ideas.push({ ...idea, source_kind: kinds.get(source_id ?? "") ?? null });
        batches.set(batch, digest);
      }
      return [...batches.values()];
    },

    markDigested: (batch, at) =>
      q.run("digest stamp", client.from("content_ideas").update({ digest_posted_at: at }).eq("user_id", userId).eq("ingest_batch", batch).is("digest_posted_at", null)),
  };
}

/** The one-time backfill over ideas from before the gate. Every query filters by the owner. */
export function supabaseBackfillDb(client: Client, userId: string): BackfillDb {
  const q = queries("brand gate backfill");
  const ideas = () => client.from("content_ideas");
  const waiting = ["inbox", "queued"] as const;
  return {
    async candidates(limit) {
      const rows = await q.rows(
        "candidates",
        ideas()
          .select(`${GATING_COLUMNS}, status, queue_rank, obsidian_path`)
          .eq("user_id", userId)
          .in("status", waiting)
          .is("gate", null)
          .order("status", { ascending: false })
          .limit(limit)
      );
      if (rows.length === 0) return [];
      const ids = rows.map((r) => r.id);
      const [drafts, experiments] = await Promise.all([
        q.rows("drafts", client.from("content_drafts").select("idea_id").eq("user_id", userId).in("idea_id", ids)),
        q.rows("experiments", client.from("content_experiments").select("idea_id").eq("user_id", userId).in("idea_id", ids).in("status", ["open", "posted"])),
      ]);
      const held = new Set([...drafts, ...experiments].map((r) => r.idea_id));
      return rows.map(({ obsidian_path, ...r }) => ({
        ...withOutline(r),
        held: obsidian_path !== null || held.has(r.id),
      }));
    },

    applyPass: (idea, o) => q.run("pass", ideas().update(passPatch(idea, o)).eq("id", idea.id).eq("user_id", userId).in("status", waiting).is("gate", null)),

    applyFail: (idea, o) =>
      q.run(
        "fail",
        ideas()
          .update({ status: "gate_failed", queue_rank: null, gate: toJson(gateRecord(o.result, false, new Date(), idea.status)) })
          .eq("id", idea.id)
          .eq("user_id", userId)
          .in("status", waiting)
          .is("gate", null)
      ),

    markSkipped: (id) =>
      q.run("skip", ideas().update({ gate: { result: null, rewritten: false, checked_at: new Date().toISOString(), skipped: true } }).eq("id", id).eq("user_id", userId).is("gate", null)),

    async refreshClickUp(id) {
      await refreshClickUpTask(client, userId, id);
    },
  };
}
