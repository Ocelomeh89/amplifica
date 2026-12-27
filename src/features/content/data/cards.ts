import { chicagoDayStart, chicagoIsoDate } from "@/features/content/engine/best-times";
import { EMPTY_FOCUS, reviewBlock, type ActiveFocus } from "@/features/content/engine/focus";
import { STALE_PENDING_MINUTES } from "@/features/content/engine/recreate";
import type { Topic } from "./topics";
import { MINUTE } from "./job";
import { messageOf } from "@/shared/guards";

// The life of a card, shared by Sharpen and Recreate: a pending row, a background job that writes three options or an
// error, and one atomic pick. Each slice supplies its table and what is particular to it.

type Outcome<O> = { status: "ready"; options: O[] } | { status: "failed"; error: string };

/** A pending row created before this instant (ISO) never finished. */
export const staleBefore = (now: Date) => new Date(now.getTime() - STALE_PENDING_MINUTES * MINUTE).toISOString();

export async function capReached(db: { countSince(since: string): Promise<number> }, cap: number, noun: string, now: Date): Promise<string | null> {
  const used = await db.countSince(chicagoDayStart(now).toISOString());
  return used >= cap ? `That's ${cap} ${noun} today. Try again tomorrow.` : null;
}

/** The review's lists as prompt text, and the topic list. A failed read means none, never a failed card. */
export async function reviewContext(db: { focus(day: string): Promise<ActiveFocus>; topics(): Promise<Topic[]> }, now: Date): Promise<{ review: string; topics: Topic[] | undefined }> {
  const [focus, topics] = await Promise.all([db.focus(chicagoIsoDate(now)).catch(() => EMPTY_FOCUS), db.topics().catch(() => undefined)]);
  return { review: reviewBlock(focus, topics ?? []), topics };
}

type Parsed<T> = { success: true; data: T } | { success: false; error: { issues: { message: string }[] } };

export function parsedOrThrow<T>(parsed: Parsed<T>): T {
  if (parsed.success) return parsed.data;
  throw new Error(parsed.error.issues.map((i) => i.message).join(" "));
}

/**
 * Stores what `make` returns, or its error; null means there was nothing to do. Never throws: it runs after the
 * response, where nobody could catch it. When the error cannot be stored either, the row stays pending and expires on
 * the next start.
 */
export async function runCard<O>(db: { finish(id: string, outcome: Outcome<O>): Promise<void> }, id: string, make: () => Promise<O[] | null>): Promise<void> {
  try {
    const options = await make();
    if (options) await db.finish(id, { status: "ready", options });
  } catch (e) {
    await db.finish(id, { status: "failed", error: messageOf(e) }).catch(() => undefined);
  }
}

/** A reason a pick cannot go through that Miguel should read. `discard` when the card is of no more use. */
export class PickRefused extends Error {
  constructor(message: string, readonly discard = false) {
    super(message);
  }
}

/** A card made before the brand gate carries no check; its text never reaches an idea. */
export function checkedOption<O extends { gate?: G }, G>(option: O | undefined, unchecked: string): O & { gate: NonNullable<G> } {
  if (!option) throw new Error("missing option");
  const { gate } = option;
  if (!gate) throw new PickRefused(unchecked);
  return { ...option, gate };
}

interface PickDb<Row> {
  claim(id: string, index: number): Promise<Row | null>;
  unclaim(id: string): Promise<void>;
  discard(id: string): Promise<boolean>;
}

/** Claims the card, then saves the picked option; the card is given back when the save does not go through. */
export async function pickCard<Row, Saved>(db: PickDb<Row>, id: string, index: number, noun: "options" | "rewrites", save: (row: Row) => Promise<Saved>): Promise<Saved | { error: string }> {
  if (!Number.isInteger(index) || index < 0 || index > 2) return { error: `Pick one of the 3 ${noun}.` };
  const row = await db.claim(id, index);
  if (!row) return { error: goneError(noun) };
  try {
    return await save(row);
  } catch (e) {
    await db.unclaim(id).catch(() => undefined);
    if (!(e instanceof PickRefused)) return { error: "Couldn't save the idea. Try again." };
    if (e.discard) await db.discard(id);
    return { error: e.message };
  }
}

export const goneError = (noun: "options" | "rewrites") => `These ${noun} are no longer available.`;
export const NOT_REPLACEABLE = "That card can't be replaced right now.";
