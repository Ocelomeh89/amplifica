import type { Json } from "@/shared/supabase/database.types";
import { UNPOSTED_DAYS } from "@/features/content/engine/unused";
import { queries, toJson, type Client } from "../db";
import { gateRecord } from "../gate/brand-gate";
import { DAY } from "../job";
import { DraftStoreError, type DraftIdea, type DraftsDb } from "./drafts";
import type { VoiceDb } from "./voice";
import { fromJson } from "@/shared/guards";

const IDEA_COLUMNS =
  "id, format, title, hook, hook_alt, belief_attacked, value_to_listener, why_it_stops, outline, quote, quote_ref, pillar, hook_type, status, gate";

type StoredGate = { draft?: { fails?: number } } | null;
type StoredIdea = Omit<DraftIdea, "has_draft" | "draft_gate_fails"> & { gate: Json };

const toIdea = (r: StoredIdea, has_draft: boolean): DraftIdea => ({ ...r, has_draft, draft_gate_fails: fromJson<StoredGate>(r.gate)?.draft?.fails ?? 0 });

async function loadVoice(client: Client, userId: string) {
  const { data, error } = await client.from("content_voice").select("profile_md, exemplars, built_from, built_at").eq("user_id", userId).maybeSingle();
  if (error) throw new Error(`voice: ${error.message}`);
  return data;
}

export function supabaseDraftsDb(client: Client, userId: string): DraftsDb {
  const q = queries("draft");
  const ideas = () => client.from("content_ideas");

  /** The idea's gate record, so draft results nest under it instead of replacing it. */
  const currentGate = async (ideaId: string) => {
    const row = await q.first("gate read", ideas().select("gate").eq("id", ideaId).eq("user_id", userId));
    return fromJson<Record<string, unknown> | null>(row?.gate ?? null) ?? {};
  };

  return {
    async queuedWithoutDraft(limit, now) {
      // Drafts are deleted at Mark posted, so this list stays small.
      const { data: drafts, error: draftError } = await client.from("content_drafts").select("idea_id").eq("user_id", userId);
      if (draftError) throw new Error(`drafts: ${draftError.message}`);
      const drafted = [...new Set(drafts.map((d) => d.idea_id))];
      // Never-used ideas (queued, more than UNPOSTED_DAYS whole days old) are hidden
      // on the Queues page; keep them out of the bare queue too. 31 days because the
      // rule is "more than 30": a 30-day-old idea is still fresh.
      const cutoff = new Date(now.getTime() - (UNPOSTED_DAYS + 1) * DAY).toISOString();
      const fresh = ideas()
        .select(IDEA_COLUMNS, { count: "exact" })
        .eq("user_id", userId)
        .eq("status", "queued")
        .or(`feedback_at.gt.${cutoff},and(feedback_at.is.null,created_at.gt.${cutoff})`);
      const undrafted = drafted.length > 0 ? fresh.not("id", "in", `(${drafted.join(",")})`) : fresh;
      const { data, error, count } = await undrafted.order("queue_rank", { ascending: true, nullsFirst: false }).order("created_at", { ascending: true }).limit(limit);
      if (error) throw new Error(`queued ideas: ${error.message}`);
      return { ideas: data.map((r) => toIdea(r, false)), total: count ?? 0 };
    },

    async ideaById(id) {
      const { data, error } = await ideas().select(IDEA_COLUMNS).eq("id", id).eq("user_id", userId).maybeSingle();
      if (error) throw new Error(`idea: ${error.message}`);
      if (!data) return null;
      const { data: drafts, error: draftError } = await client.from("content_drafts").select("id").eq("idea_id", id).eq("user_id", userId).limit(1);
      if (draftError) throw new Error(`drafts: ${draftError.message}`);
      return toIdea(data, drafts.length > 0);
    },

    async setGate(ideaId, { result, checked_at }) {
      const gate = toJson({ ...(await currentGate(ideaId)), draft: { result, checked_at } });
      await q.run("gate", ideas().update({ gate }).eq("id", ideaId).eq("user_id", userId));
    },

    async gateFail(ideaId, result, fails, final) {
      const current = await currentGate(ideaId);
      const draft = { result, fails, checked_at: new Date().toISOString() };
      // A final fail is the idea's verdict now, so its reasons show on the Didn't pass list.
      const patch = final
        ? { gate: toJson({ ...gateRecord(result, false, new Date(), "queued"), draft }), status: "gate_failed" as const, queue_rank: null }
        : { gate: toJson({ ...current, draft }) };
      await q.run("gate fail", ideas().update(patch).eq("id", ideaId).eq("user_id", userId).eq("status", "queued"));
    },

    voice: () => loadVoice(client, userId),

    async storeDraft(a) {
      const { error } = await client.rpc("content_store_draft", {
        p_user_id: userId,
        p_idea_id: a.idea_id,
        p_raw: a.raw,
        p_humanized: a.humanized,
        p_lint: toJson(a.lint),
        p_model: a.model,
        p_obsidian_path: a.obsidian_path,
        p_redo: a.redo,
      });
      if (!error) return;
      if (error.message.includes("idea_not_queued")) throw new DraftStoreError("idea_not_queued");
      if (error.message.includes("draft_exists") || error.code === "23505") throw new DraftStoreError("draft_exists");
      throw new Error(`store draft: ${error.message}`);
    },
  };
}

/** Called by Mark posted: the Obsidian file is now the final, so the app copies go. */
export const deleteIdeaDrafts = (client: Client, userId: string, ideaId: string): Promise<void> =>
  queries("delete").run("drafts", client.from("content_drafts").delete().eq("idea_id", ideaId).eq("user_id", userId));

export function supabaseVoiceDb(client: Client, userId: string): VoiceDb {
  return {
    voice: () => loadVoice(client, userId),
    upsertVoice: ({ profile_md, exemplars, files, previous_profile_md, built_at }) =>
      queries("upsert").run(
        "voice",
        client
          .from("content_voice")
          .upsert({ user_id: userId, profile_md, exemplars: toJson(exemplars), built_from: toJson({ files, previous_profile_md }), built_at, updated_at: built_at }, { onConflict: "user_id" })
      ),
  };
}
