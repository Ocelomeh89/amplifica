import { STALE_PENDING_MINUTES } from "@/features/content/engine/recreate";
import type { SharpenOption } from "@/features/content/engine/sharpen";
import type { Json } from "@/shared/supabase/database.types";
import { queries, toJson, type Client } from "../db";
import { MINUTE } from "../job";
import { loadActiveRules, loadFocus } from "../shared-reads";
import { loadTopics } from "../topics";
import type { SharpenDb, SharpenRow } from "./sharpen";
import { fromJson } from "@/shared/guards";

const COLUMNS = "id, idea_id, note_id, status, options, error, chips, text, created_at";
const IDEA_COLUMNS = "id, title, hook, belief_attacked, value_to_listener, why_it_stops, outline, pillar, format, status, obsidian_path";

const toRow = (r: Omit<SharpenRow, "options"> & { options: Json }): SharpenRow => ({ ...r, options: fromJson<SharpenOption[] | null>(r.options) ?? [] });

const beats = (outline: Json): string[] =>
  (fromJson<({ beat?: string } | null)[] | null>(outline) ?? []).map((b) => b?.beat ?? "").filter(Boolean);

/** Every query filters by the owner: the background job runs with the admin client, which bypasses RLS. */
export function supabaseSharpenDb(client: Client, userId: string): SharpenDb & { liveForIdeas(ideaIds: string[], now: Date): Promise<Map<string, SharpenRow>> } {
  const q = queries("sharpen");
  const sharpens = () => client.from("content_sharpens");

  return {
    async idea(id) {
      const row = await q.first("idea", client.from("content_ideas").select(IDEA_COLUMNS).eq("id", id).eq("user_id", userId).limit(1));
      if (!row) return null;
      const [drafts, briefs] = await Promise.all([
        q.rows("drafts", client.from("content_drafts").select("idea_id").eq("user_id", userId).eq("idea_id", id).limit(1)),
        q.rows("briefs", client.from("content_experiments").select("id").eq("user_id", userId).eq("idea_id", id).in("status", ["open", "posted"]).limit(1)),
      ]);
      const { obsidian_path, outline, ...idea } = row;
      return { ...idea, outline: beats(outline), drafted: Boolean(obsidian_path) || drafts.length > 0, heldByBrief: briefs.length > 0 };
    },

    expireStale: (ideaId, before) =>
      q.run("expire", sharpens().update({ status: "failed", error: "Timed out" }).eq("user_id", userId).eq("idea_id", ideaId).eq("status", "pending").lt("created_at", before)),

    countSince: (since) => q.count("count", sharpens().select("id", { count: "exact", head: true }).eq("user_id", userId).gte("created_at", since)),

    async live(ideaId) {
      const row = await q.first("live", sharpens().select(COLUMNS).eq("user_id", userId).eq("idea_id", ideaId).in("status", ["pending", "ready"]).limit(1));
      return row && toRow(row);
    },

    insertNote: (n) =>
      q.insertedId("note", client.from("content_taste_notes").insert({ user_id: userId, idea_id: n.ideaId, chips: n.chips, text: n.text, source: n.source }).select("id")),

    insertPending: (ideaId, noteId, chips, text) =>
      q.insertUnlessTaken("insert", sharpens().insert({ user_id: userId, idea_id: ideaId, note_id: noteId, chips, text }).select("id")),

    async get(id) {
      const row = await q.first("get", sharpens().select(COLUMNS).eq("id", id).eq("user_id", userId).limit(1));
      return row && toRow(row);
    },

    finish: (id, patch) =>
      q.run("finish", sharpens().update(patch.status === "ready" ? { ...patch, options: toJson(patch.options) } : patch).eq("id", id).eq("user_id", userId).eq("status", "pending")),

    async claim(id, index) {
      const row = await q.first("claim", sharpens().update({ status: "picked", picked_index: index }).eq("id", id).eq("user_id", userId).eq("status", "ready").select(COLUMNS));
      return row && toRow(row);
    },

    unclaim: (id) => q.run("unclaim", sharpens().update({ status: "ready", picked_index: null }).eq("id", id).eq("user_id", userId).eq("status", "picked")),

    discard: (id) =>
      q.changed("discard", sharpens().update({ status: "discarded" }).eq("id", id).eq("user_id", userId).in("status", ["pending", "ready", "failed"]).select("id")),

    patchIdea: (id, patch) =>
      q.changed(
        "patch idea",
        client.from("content_ideas").update({ ...patch, outline: toJson(patch.outline) }).eq("id", id).eq("user_id", userId).in("status", ["inbox", "queued"]).select("id")
      ),

    topics: () => loadTopics(client, userId),
    focus: (day) => loadFocus(client, userId, day),
    activeRules: () => loadActiveRules(client, userId, "sharpen"),

    /** The live card for each idea: pending (a stale one shown as failed) and ready. */
    async liveForIdeas(ideaIds, now) {
      const out = new Map<string, SharpenRow>();
      if (ideaIds.length === 0) return out;
      const rows = await q.rows(
        "live cards",
        sharpens().select(COLUMNS).eq("user_id", userId).in("idea_id", ideaIds).in("status", ["pending", "ready"]).order("created_at", { ascending: false })
      );
      const staleBefore = now.getTime() - STALE_PENDING_MINUTES * MINUTE;
      for (const row of rows.map(toRow)) {
        const stale = row.status === "pending" && new Date(row.created_at).getTime() < staleBefore;
        if (!out.has(row.idea_id)) out.set(row.idea_id, stale ? { ...row, status: "failed", error: "Timed out" } : row);
      }
      return out;
    },
  };
}
