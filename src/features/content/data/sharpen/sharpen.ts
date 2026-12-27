import {
  SHARPEN_TOOL_NAME,
  renderSharpenTurn,
  sharpenIdeaPatch,
  sharpenOutputSchema,
  sharpenSystemPrompt,
  sharpenToolSchema,
  type SharpenIdea,
  type SharpenOption,
} from "@/features/content/engine/sharpen";
import { NOTE_TEXT_MAX, SHARPEN_CHIPS, SHARPEN_DAILY_CAP, type SharpenStatus } from "@/features/content/engine/taste";
import type { ToolCaller } from "../claude";
import { gateColumns, gateOptions } from "../gate/brand-gate";
import type { Topic } from "../topics";
import type { ActiveFocus } from "@/features/content/engine/focus";


export const NO_BRAND_REWRITE = "None of the rewrites met the brand standard.";

const sharpenGateFields = (o: SharpenOption) => ({
  title: o.title,
  hook: o.hook,
  belief_attacked: o.belief_attacked,
  value_to_listener: o.value_to_listener,
  why_it_stops: o.why_it_stops,
  outline: o.outline,
});
import { NOT_REPLACEABLE, PickRefused, capReached, checkedOption, goneError, parsedOrThrow, pickCard, reviewContext, runCard, staleBefore } from "../cards";

// Sharpen, behind an interface so every branch is testable without a database: start a
// card, let the job write its three rewrites, pick one atomically.


export type SharpenRow = {
  id: string;
  idea_id: string;
  note_id: string | null;
  status: SharpenStatus;
  options: SharpenOption[];
  error: string;
  chips: string[];
  text: string;
  created_at: string;
};

export type IdeaForSharpen = SharpenIdea & { id: string; status: string; drafted: boolean; heldByBrief: boolean };

export interface SharpenDb {
  idea(id: string): Promise<IdeaForSharpen | null>;
  /** Marks the idea's pending rows created before `before` (ISO) as failed with "Timed out". */
  expireStale(ideaId: string, before: string): Promise<void>;
  /** Rows created since this ISO instant, whatever their status. */
  countSince(since: string): Promise<number>;
  live(ideaId: string): Promise<SharpenRow | null>;
  insertNote(n: { ideaId: string; chips: string[]; text: string; source: "sharpen" }): Promise<string>;
  /** The new row's id, or null when a live row for this idea already exists. */
  insertPending(ideaId: string, noteId: string | null, chips: string[], text: string): Promise<string | null>;
  get(id: string): Promise<SharpenRow | null>;
  /** Writes the outcome only while the row is still pending. */
  finish(id: string, patch: { status: "ready"; options: SharpenOption[] } | { status: "failed"; error: string }): Promise<void>;
  /** ready to picked in one conditional update. Null when the row was not ready. */
  claim(id: string, index: number): Promise<SharpenRow | null>;
  unclaim(id: string): Promise<void>;
  /** pending, ready or failed to discarded. False when it was none of those. */
  discard(id: string): Promise<boolean>;
  /** Rewrites the idea only while it is still inbox or queued; false when no row matched. */
  patchIdea(id: string, patch: ReturnType<typeof sharpenIdeaPatch> & ReturnType<typeof gateColumns>): Promise<boolean>;
  activeRules(): Promise<string[]>;
  /** The owner's topic list, for the brand gate. */
  topics(): Promise<Topic[]>;
  /** The review's active skip and double-down lists on a day. */
  focus(day: string): Promise<ActiveFocus>;
}

export type SharpenStart = { ok: true; id: string; noteId: string | null } | { ok: false; error: string };

/** Why an idea cannot be sharpened right now, or null. */
export function sharpenBlock(idea: IdeaForSharpen | null): string | null {
  if (!idea) return "That idea was not found.";
  if (idea.status !== "inbox" && idea.status !== "queued") return "Only Inbox and queued ideas can be sharpened.";
  if (idea.drafted) return "Already drafted.";
  if (idea.heldByBrief) return "This idea is in today's brief.";
  return null;
}

const cleanChips = (chips: string[]) => chips.filter((c): c is (typeof SHARPEN_CHIPS)[number] => (SHARPEN_CHIPS as readonly string[]).includes(c));

const checkCap = (db: SharpenDb, now: Date) => capReached(db, SHARPEN_DAILY_CAP, "sharpens", now);

/** Everything a start checks except the request itself; shared with retry, which reuses a note. */
async function open(db: SharpenDb, ideaId: string, now: Date): Promise<string | null> {
  const blocked = sharpenBlock(await db.idea(ideaId));
  if (blocked) return blocked;
  await db.expireStale(ideaId, staleBefore(now));
  if (await db.live(ideaId)) return "This idea is already being sharpened.";
  return await checkCap(db, now);
}

export async function startSharpen(db: SharpenDb, ideaId: string, input: { chips: string[]; text: string }, now: Date): Promise<SharpenStart> {
  const chips = cleanChips(input.chips);
  const text = input.text.trim().slice(0, NOTE_TEXT_MAX);
  if (chips.length === 0 && text === "") return { ok: false, error: "Say what's off first." };
  const refused = await open(db, ideaId, now);
  if (refused) return { ok: false, error: refused };
  const noteId = await db.insertNote({ ideaId, chips, text, source: "sharpen" });
  const id = await db.insertPending(ideaId, noteId, chips, text);
  if (id === null) return { ok: false, error: "This idea is already being sharpened." };
  return { ok: true, id, noteId };
}

/** Writes the row's outcome. Never throws. */
export function runSharpen(db: SharpenDb, caller: ToolCaller, id: string): Promise<void> {
  return runCard(db, id, async () => {
    const row = await db.get(id);
    if (row?.status !== "pending") return null;
    const idea = await db.idea(row.idea_id);
    if (!idea) throw new Error("The idea is gone.");
    const { review, topics } = await reviewContext(db, new Date());
    const raw = await caller.call({
      system: sharpenSystemPrompt(await db.activeRules(), review),
      text: renderSharpenTurn({ idea, chips: row.chips, text: row.text }),
      tool: { name: SHARPEN_TOOL_NAME, description: "Record the 3 rewrites of the idea.", schema: sharpenToolSchema() },
      maxTokens: 4000,
    });
    const { options } = parsedOrThrow(sharpenOutputSchema.safeParse(raw));
    // The brand gate: a rewrite that misses the standard is dropped, never shown.
    const kept = await gateOptions(caller, options, sharpenGateFields, idea.format, topics);
    if (kept.length === 0) throw new Error(NO_BRAND_REWRITE);
    return kept;
  });
}

export function pickSharpen(db: SharpenDb, id: string, index: number): Promise<{ ideaId: string; queued: boolean } | { error: string }> {
  return pickCard(db, id, index, "rewrites", async (row) => {
    const idea = await db.idea(row.idea_id);
    // The idea may have moved on since the card was made: drafted, briefed, passed or posted.
    const blocked = sharpenBlock(idea);
    if (blocked || !idea) throw new PickRefused(blocked ?? "That idea was not found.", true);
    const option = checkedOption(row.options[index], "These rewrites are from before the brand check. Press Try again.");
    if (!(await db.patchIdea(idea.id, { ...sharpenIdeaPatch(option, idea.hook), ...gateColumns(option.gate, new Date()) }))) throw new Error("idea not written");
    return { ideaId: idea.id, queued: idea.status === "queued" };
  });
}

/** Replaces a card: discard it, then start a new run for the same idea with the same notes. */
export async function retrySharpen(db: SharpenDb, id: string, now: Date): Promise<SharpenStart> {
  const row = await db.get(id);
  if (!row) return { ok: false, error: goneError("rewrites") };
  // Check before discarding: a refused start must not cost Miguel the card he has.
  const blocked = sharpenBlock(await db.idea(row.idea_id));
  if (blocked) return { ok: false, error: blocked };
  await db.expireStale(row.idea_id, staleBefore(now));
  const cap = await checkCap(db, now);
  if (cap) return { ok: false, error: cap };
  if (!(await db.discard(id))) return { ok: false, error: NOT_REPLACEABLE };
  const newId = await db.insertPending(row.idea_id, row.note_id, row.chips, row.text);
  if (newId === null) return { ok: false, error: "This idea is already being sharpened." };
  return { ok: true, id: newId, noteId: row.note_id };
}

export async function cancelSharpen(db: SharpenDb, id: string): Promise<{ error: string | null }> {
  return (await db.discard(id)) ? { error: null } : { error: "That card can't be cancelled right now." };
}
