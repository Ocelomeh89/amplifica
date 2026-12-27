import { PROPOSALS_DAILY_CAP } from "@/features/content/engine/taste";
import { queries, type Client } from "../db";
import { chicagoDayStart } from "@/features/content/engine/best-times";
import type { NoteRow, RuleRow, TasteDb } from "./taste";

const NOTE_COLUMNS = "id, idea_id, chips, text, source, proposal_id, created_at";
const RULE_COLUMNS = "id, rule, status, origin, evidence_count, last_evidence_at, note_ids, created_at";
const NOTES_ON_PAGE = 200;

/** Every query filters by the owner: the background proposal runs with the admin client, which bypasses RLS. */
export function supabaseTasteDb(client: Client, userId: string): TasteDb {
  const q = queries("taste");
  const notes = () => client.from("content_taste_notes");
  const rules = () => client.from("content_taste_rules");
  const proposals = () => client.from("content_taste_proposals");

  /** Notes with the title and hook of the idea each one was about. */
  const withIdeas = async (rows: Omit<NoteRow, "idea">[]): Promise<NoteRow[]> => {
    const ideaIds = [...new Set(rows.flatMap((r) => r.idea_id ?? []))];
    const ideas = ideaIds.length > 0 ? await q.rows("note ideas", client.from("content_ideas").select("id, title, hook").eq("user_id", userId).in("id", ideaIds)) : [];
    const byId = new Map(ideas.map(({ id, ...idea }) => [id, idea]));
    return rows.map((r) => ({ ...r, idea: byId.get(r.idea_id ?? "") ?? null }));
  };

  const db: TasteDb = {
    insertNote: (n) => q.insertedId("note", notes().insert({ user_id: userId, idea_id: n.ideaId, chips: n.chips, text: n.text, source: n.source }).select("id")),
    unusedNotes: async () => withIdeas(await q.rows("unused notes", notes().select(NOTE_COLUMNS).eq("user_id", userId).is("proposal_id", null).order("created_at", { ascending: true }))),
    rules: () => q.rows("rules", rules().select(RULE_COLUMNS).eq("user_id", userId).order("created_at", { ascending: false })),

    proposalsSince: (since) => q.count("proposal count", proposals().select("id", { count: "exact", head: true }).eq("user_id", userId).gte("created_at", since)),
    livePending: (before) => q.first("live proposal", proposals().select("id").eq("user_id", userId).eq("status", "pending").gte("created_at", before).limit(1)),
    expireStaleProposals: (before) =>
      q.run("expire proposals", proposals().update({ status: "failed", error: "Timed out" }).eq("user_id", userId).eq("status", "pending").lt("created_at", before)),
    insertProposal: (kind) => q.insertUnlessTaken("proposal", proposals().insert({ user_id: userId, kind }).select("id")),
    finishProposal: (id, patch) => q.run("finish proposal", proposals().update(patch).eq("id", id).eq("user_id", userId)),
    applyProposal: (id, merged, noteIds, at) =>
      q.run(
        "apply proposal",
        client.rpc("content_apply_taste_proposal", { p_user: userId, p_proposal: id, p_inserts: merged.inserts, p_evidence: merged.evidence, p_notes: noteIds, p_at: at })
      ),

    setRule: (id, patch) =>
      q.changed("set rule", rules().update({ ...patch, ...(patch.status && { active: patch.status === "active" }) }).eq("id", id).eq("user_id", userId).select("id")),
    insertManualRule: (rule) =>
      q.insertedId("manual rule", rules().insert({ user_id: userId, rule, origin: "manual", status: "active", active: true, evidence_count: 0 }).select("id")),

    async page(now) {
      const [allRules, used, noteRows] = await Promise.all([
        db.rules(),
        db.proposalsSince(chicagoDayStart(now).toISOString()),
        q.rows("notes", notes().select(NOTE_COLUMNS).eq("user_id", userId).order("created_at", { ascending: false }).limit(NOTES_ON_PAGE)),
      ]);
      const all = await withIdeas(noteRows);
      const byId = new Map(all.map((n) => [n.id, n]));
      const withNotes = (r: RuleRow) => ({ ...r, notes: r.note_ids.flatMap((id) => byId.get(id) ?? []) });
      return {
        proposed: allRules.filter((r) => r.status === "proposed").map(withNotes),
        active: allRules.filter((r) => r.status === "active").map(withNotes),
        off: allRules.filter((r) => r.status === "off"),
        notes: all,
        waiting: all.filter((n) => n.proposal_id === null).length,
        proposalsLeft: Math.max(0, PROPOSALS_DAILY_CAP - used),
      };
    },
  };
  return db;
}
