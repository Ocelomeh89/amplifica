import type { Json } from "@/shared/supabase/database.types";
import { DROPPED_OUTCOMES } from "@/features/content/engine/discovery";
import { queries, toJson, type Client } from "../db";
import { chicagoDayStart } from "@/features/content/engine/best-times";
import { buildDiscoveryPage, type CandidateRow, type DiscoveryDb, type DiscoveryPage } from "./discovery";
import { fromJson } from "@/shared/guards";

const CREATOR_COLUMNS = "id, username, status, last_pulled_at, last_pull_status, suggested_at";
const CANDIDATE_COLUMNS = "id, username, outcome, reason, found_via, followers, own_followers, bio, sample, reader, confidence, evidence, popular_count, attempts, looked_at";
const RUN_COLUMNS = "id, week_start, kind, apify_run_id, usernames, status, error, cap_usd, cost_usd, own_followers, items, started_at, finished_at";

const CANDIDATE_DEFAULTS = {
  reason: "",
  found_via: "",
  followers: null,
  own_followers: null,
  bio: "",
  reader: "" as const,
  confidence: null,
  evidence: [],
  popular_count: 0,
  attempts: 0,
};

type StoredCandidate = Omit<CandidateRow, "sample" | "evidence"> & { sample: Json; evidence: string[] | null };
const toCandidate = (r: StoredCandidate): CandidateRow => ({ ...r, sample: fromJson<CandidateRow["sample"] | null>(r.sample) ?? [], evidence: r.evidence ?? [] });

/**
 * Every query filters by the owner: the cron and the endpoint run with the admin client, which bypasses
 * RLS. `decide`, `lapse` and `setCandidate` are conditional writes: they report false when the row moved first.
 */
export function supabaseDiscoveryDb(client: Client, userId: string): DiscoveryDb & { discoveryPage(now: Date): Promise<DiscoveryPage> } {
  const q = queries("discovery");
  const creators = () => client.from("content_creators");
  const candidates = () => client.from("content_creator_candidates");
  const runs = () => client.from("content_discovery_runs");
  const calls = () => client.from("content_discovery_calls");

  const db: DiscoveryDb = {
    creators: () => q.rows("creators", creators().select(CREATOR_COLUMNS).eq("user_id", userId).order("username")),

    candidates: async (outcomes) =>
      (await q.rows("candidates", candidates().select(CANDIDATE_COLUMNS).eq("user_id", userId).in("outcome", outcomes).order("looked_at"))).map(toCandidate),

    async candidatesByUsername(usernames) {
      if (usernames.length === 0) return [];
      return (await q.rows("candidates by username", candidates().select(CANDIDATE_COLUMNS).eq("user_id", userId).in("username", usernames))).map(toCandidate);
    },

    async upsertCandidates(rows, at) {
      if (rows.length === 0) return;
      // A full row each time: an account looked at again after 90 days starts clean.
      const payload = rows.map(({ id: _id, sample, ...r }) => ({ ...CANDIDATE_DEFAULTS, looked_at: at, ...r, sample: toJson(sample ?? []), user_id: userId }));
      await q.run("upsert candidates", candidates().upsert(payload, { onConflict: "user_id,username" }));
    },

    setCandidate: (id, expect, { id: _id, username: _username, sample, ...patch }, at) =>
      q.changed(
        "set candidate",
        candidates()
          .update({ ...patch, ...(sample && { sample: toJson(sample) }), looked_at: at })
          .eq("id", id)
          .eq("user_id", userId)
          .eq("outcome", expect)
          .select("id")
      ),

    runsForWeek: (weekStart) => q.rows("runs for week", runs().select(RUN_COLUMNS).eq("user_id", userId).eq("week_start", weekStart).order("started_at")),
    pendingRuns: () => q.rows("pending runs", runs().select(RUN_COLUMNS).eq("user_id", userId).eq("status", "pending").order("started_at")),
    insertRun: (row) => q.insertedId("insert run", runs().insert({ ...row, user_id: userId }).select("id")),
    updateRun: (id, { id: _id, week_start: _week, kind: _kind, started_at: _started, ...patch }) =>
      q.run("update run", runs().update(patch).eq("id", id).eq("user_id", userId)),

    suggest: (username, at) =>
      q.changed(
        "suggest",
        creators()
          .upsert({ user_id: userId, platform: "instagram", username, status: "suggested", suggested_at: at }, { onConflict: "user_id,platform,username", ignoreDuplicates: true })
          .select("id")
      ),

    async lapse(creatorId, username, at) {
      if (!(await q.changed("lapse", creators().delete().eq("id", creatorId).eq("user_id", userId).eq("status", "suggested").select("id")))) return;
      await q.run(
        "lapse candidate",
        candidates().update({ outcome: "lapsed", reason: "Not answered in 4 weeks", looked_at: at }).eq("user_id", userId).eq("username", username).eq("outcome", "suggested")
      );
    },

    decide: (creatorId, to, reason, at) =>
      q.changed(
        "decide",
        creators().update({ status: to, decline_reason: reason, decided_at: at }).eq("id", creatorId).eq("user_id", userId).eq("status", "suggested").select("id")
      ),

    async declines(limit) {
      const declined = await q.rows(
        "declines",
        creators().select("username, decline_reason").eq("user_id", userId).eq("status", "declined").order("decided_at", { ascending: false }).limit(limit)
      );
      if (declined.length === 0) return [];
      const bios = await q.rows("decline bios", candidates().select("username, bio").eq("user_id", userId).in("username", declined.map((r) => r.username)));
      const bioOf = new Map(bios.map((b) => [b.username, b.bio]));
      return declined.map((r) => ({ username: r.username, bio: bioOf.get(r.username) ?? "", reason: r.decline_reason }));
    },

    logCall: (trigger, note, at) => q.run("log call", calls().insert({ user_id: userId, trigger, note, created_at: at })),
    callsSince: async (trigger, since) => (await q.rows("calls since", calls().select("id").eq("user_id", userId).eq("trigger", trigger).gte("created_at", since))).length,
  };

  return {
    ...db,
    async discoveryPage(now) {
      const [creatorRows, candidateRows, buttonCallsToday, last] = await Promise.all([
        db.creators(),
        db.candidates(["suggested", ...DROPPED_OUTCOMES]),
        db.callsSince("button", chicagoDayStart(now).toISOString()),
        q.first("last call", calls().select("note, created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(1)),
      ]);
      return buildDiscoveryPage({ creators: creatorRows, candidates: candidateRows, lastCall: last && { note: last.note, at: last.created_at }, buttonCallsToday });
    },
  };
}
