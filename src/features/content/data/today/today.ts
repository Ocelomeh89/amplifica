import { NO_MULTIPLIER, type Multiplier } from "@/features/content/engine/baseline";
import { chicagoDayStart, chicagoIsoDate } from "@/features/content/engine/best-times";
import {
  NEW_FORMAT,
  candidateTests,
  competitorTest,
  controlRecipe,
  judgeExperiment,
  pickDay,
  pickMoment,
  renderReason,
  type Control,
  type Evidence,
  type ExperimentStatus,
  type JudgeMetrics,
  type LiveTest,
  type RunKind,
  type TallyRow,
  type Test,
  type Variable,
  type Verdict,
} from "@/features/content/engine/experiments";
import type { NormalizedPost } from "@/features/content/engine/normalize";
import type { IdeaStatus } from "@/features/content/engine/types";
import {
  BRIEF_TOOL_NAME,
  HOOK_MAX as BRIEF_HOOK_MAX,
  SAY_MAX,
  SAY_MIN,
  briefIdeaPatch,
  briefOutputSchema,
  briefSystemPrompt,
  briefToolSchema,
  competitorReason,
  momentIdea,
  recipeFor,
  renderBriefTurn,
  type BriefOut,
  type BriefSlotInput,
  type CompetitorInput,
  type MomentIdea,
} from "@/features/content/engine/today-brief";
import { sharesCopiedRun } from "@/features/content/engine/competitors";
import type { ToolCaller } from "../claude";
import { gatePiece, gateRecord, type GateRecord } from "../gate/brand-gate";
import type { Topic } from "../topics";
import { EMPTY_FOCUS, evidenceWithoutSkipped, reviewBlock, type ActiveFocus } from "@/features/content/engine/focus";
import type { CompetitorPostRow } from "../competitors/competitors";
import { MINUTE } from "../job";
import { messageOf } from "@/shared/guards";

// Slice 5: the day's briefs. Everything here runs against TodayDb so the flow is tested
// without a database. The background entry points never throw: they run after the
// response (or inside the cron), where nobody could catch it.

/** On-demand briefs (swap, moment, make now) allowed per America/Chicago day. */
export const TODAY_DAILY_CAP = 5;
/** Generation inside the metrics cron is skipped with fewer seconds than this left. */
export const TODAY_MIN_SECONDS = 150;
/** A pending run older than this is shown as timed out and may be started again. */
export const STALE_RUN_MINUTES = 10;

export type ExperimentRow = {
  id: string;
  idea_id: string;
  day: string;
  slot: number;
  kind: "proposed" | "moment" | "competitor";
  moment: string;
  variable: Variable;
  value: string;
  recipe: Record<string, string>;
  reason: string;
  status: ExperimentStatus;
  post_id: string | null;
  judge_at: string | null;
  verdict: Verdict | null;
  judge_metrics: JudgeMetrics | { reason: string } | Record<string, never>;
  judged_at: string | null;
  competitor_post_id: string | null;
  created_at: string;
};

/** A fresh, popular, tagged competitor post that has never seeded a brief (slice 6). */
export type CompetitorCandidate = { post: CompetitorPostRow; username: string; multiple: number; thin: boolean };

export type RunRow = {
  id: string;
  day: string;
  kind: RunKind;
  status: "pending" | "ready" | "failed";
  experiment_id: string | null;
  error: string;
  created_at: string;
};
export type OnDemandRun = RunRow & { kind: "swap" | "moment" };

export type IdeaLite = { id: string; title: string; hook: string; pillar: string; hook_alt: string | null; status: string; hook_type: string; topic: string };
/** What a brief rewrite changes, so a failed run can put it back (gate and pillar included). */
export type IdeaSnapshot = { hook: string; hook_alt: string | null; hook_type: string; title: string; outline: unknown; status: IdeaStatus; score: number; gate?: unknown; pillar?: string; topic?: string };

export type BriefCompetitor = { username: string; url: string; multiple: number; thin: boolean; pushes_belief: string | null; format_note: string | null };

export type BriefView = ExperimentRow & {
  idea: { id: string; title: string; hook: string; outline: { beat: string }[]; status: string } | null;
  post: { id: string; url: string } | null;
  /** The competitor post a brief came from, while the brief still carries the link (slice 6). */
  competitor: BriefCompetitor | null;
};

export type TodayPage = {
  day: string;
  briefs: BriefView[];
  cronRun: RunRow | null;
  pendingRuns: RunRow[];
  /** Today's failed swap and moment runs, newest first, so the page can say why nothing appeared. */
  failedRuns: OnDemandRun[];
  verdicts: BriefView[];
  tally: TallyRow[];
  youtube: { id: string; title: string }[];
};

export type PostMath = { multiplier: Multiplier; normalized: Pick<NormalizedPost, "n_saves" | "n_watch"> | null };

export type NewExperiment = Omit<ExperimentRow, "id" | "created_at">;
export type ExperimentPatch = Partial<Pick<NewExperiment, "status" | "verdict" | "judge_metrics" | "judged_at" | "post_id" | "judge_at" | "variable" | "value" | "recipe" | "reason" | "idea_id" | "kind" | "competitor_post_id">>;

export interface TodayDb {
  /** The owner's topic list, for the brand gate. */
  topics(): Promise<Topic[]>;
  evidence(now: Date): Promise<{ ev: Evidence; winnerHooks: string[]; recentHooks: string[] }>;
  /** (variable, value) pairs held by an open or posted experiment. */
  liveTests(): Promise<LiveTest[]>;
  /** Today's experiments that are not skipped or discarded. */
  liveSlots(day: string): Promise<ExperimentRow[]>;
  /** Inbox Reel ideas with no live experiment, best score first. */
  /** Ideas with a skipped hook or topic are left out, and ideas with a double-down topic come first, before the cut to `limit`. */
  unclaimedInboxIdeas(limit: number, focus: ActiveFocus): Promise<IdeaLite[]>;
  /** The review's active skip and double-down lists on a day. */
  focus(day: string): Promise<ActiveFocus>;
  idea(id: string): Promise<IdeaLite | null>;
  getExperiment(id: string): Promise<ExperimentRow | null>;
  insertExperiment(row: NewExperiment): Promise<string>;
  updateExperiment(id: string, patch: ExperimentPatch): Promise<void>;
  /** Rewrites an Inbox or queued idea; returns what it was, or null when it is gone or already posted. */
  patchIdea(id: string, patch: BriefPatch): Promise<IdeaSnapshot | null>;
  restoreIdea(id: string, snapshot: IdeaSnapshot): Promise<void>;
  /** Back to the Inbox with no queue rank; only touches an idea that is still queued. */
  returnToInbox(ideaId: string): Promise<void>;
  insertMomentSource(moment: string, day: string): Promise<string>;
  insertMomentIdea(idea: MomentIdea, gate?: GateRecord): Promise<string>;
  runFor(day: string, kind: RunKind): Promise<RunRow | null>;
  getRun(id: string): Promise<RunRow | null>;
  /** Null when the day's cron run already exists. */
  insertRun(row: { day: string; kind: RunKind }): Promise<string | null>;
  updateRun(id: string, patch: Partial<Pick<RunRow, "status" | "error" | "experiment_id">>): Promise<void>;
  /** Swap and moment runs since the instant, for the daily cap. */
  countRunsSince(since: string): Promise<number>;
  openBefore(day: string): Promise<ExperimentRow[]>;
  postedToJudge(): Promise<{ exp: ExperimentRow; posted_at: string }[]>;
  postMath(postIds: string[], now: Date): Promise<Map<string, PostMath>>;
  page(day: string, now: Date): Promise<TodayPage>;
  /** The most popular fresh, tagged, unbriefed post of a watching creator, or null. */
  competitorCandidate(day: string, now: Date): Promise<CompetitorCandidate | null>;
  /** A post seeds at most one brief: stamped whatever happens to the brief. */
  markCompetitorBriefed(postId: string, at: string): Promise<void>;
  /** The `competitor` source a topic brief's idea hangs from; `meta.angle` is the source value. */
  insertCompetitorSource(c: CompetitorCandidate, angle: string): Promise<string>;
  /** Miguel's approved taste rules, best evidence first. */
  activeRules(): Promise<string[]>;
  /** Cancels a live Sharpen on the idea: once a brief claims it, a later Pick must not overwrite the brief. */
  discardSharpen(ideaId: string): Promise<void>;
}

/** The cron run's error text when there was nothing in the Inbox to brief. Make now may run again after it. */
export const EMPTY_INBOX = "Inbox is empty";
const capMessage = `That's ${TODAY_DAILY_CAP} briefs today. Try again tomorrow.`;
const isStale = (r: RunRow, now: Date) => r.status === "pending" && now.getTime() - new Date(r.created_at).getTime() > STALE_RUN_MINUTES * MINUTE;

/** Yesterday's unposted briefs are skipped and their ideas go back to the Inbox. */
export async function expireUnposted(db: TodayDb, now: Date): Promise<number> {
  const stale = await db.openBefore(chicagoIsoDate(now));
  for (const e of stale) {
    await db.updateExperiment(e.id, { status: "skipped" });
    await db.returnToInbox(e.idea_id);
  }
  return stale.length;
}

/** Judges posted experiments whose post has a day-7 figure; closes the ones that never got one. */
export async function judgeDue(db: TodayDb, now: Date): Promise<{ judged: number; unjudged: number }> {
  const due = await db.postedToJudge();
  if (due.length === 0) return { judged: 0, unjudged: 0 };
  const math = await db.postMath(due.flatMap((d) => d.exp.post_id ?? []), now);
  let judged = 0;
  let unjudged = 0;
  for (const { exp, posted_at } of due) {
    const m = math.get(exp.post_id ?? "");
    const result = judgeExperiment({
      postedAt: posted_at,
      multiplier: m?.multiplier ?? NO_MULTIPLIER,
      normalized: m?.normalized ?? null,
      now,
    });
    if (!result) continue;
    if (result.status === "judged") {
      await db.updateExperiment(exp.id, { status: "judged", verdict: result.verdict, judge_metrics: result.judge_metrics, judged_at: now.toISOString() });
      judged += 1;
    } else {
      await db.updateExperiment(exp.id, { status: "unjudged", judge_metrics: { reason: result.reason }, judged_at: now.toISOString() });
      unjudged += 1;
    }
  }
  return { judged, unjudged };
}

type Started = { ok: true; runId: string } | { ok: false; error: string };

/** Takes the day's cron run: new, or a failed or timed-out one reused. Never a ready or live one. */
export async function beginCron(db: TodayDb, now: Date): Promise<Started> {
  const day = chicagoIsoDate(now);
  const existing = await db.runFor(day, "cron");
  if (!existing) {
    const id = await db.insertRun({ day, kind: "cron" });
    return id === null ? { ok: false, error: "Today's briefs are already being made." } : { ok: true, runId: id };
  }
  if (existing.status === "ready" && existing.error !== EMPTY_INBOX) return { ok: false, error: "Today's briefs are already made." };
  if (existing.status === "pending" && !isStale(existing, now)) return { ok: false, error: "Today's briefs are already being made." };
  await db.updateRun(existing.id, { status: "pending", error: "" });
  return { ok: true, runId: existing.id };
}

/** Make now: reuse the day's failed run, then run the same body as the cron. */
export async function makeNow(db: TodayDb, now: Date): Promise<Started> {
  const used = await db.countRunsSince(chicagoDayStart(now).toISOString());
  if (used >= TODAY_DAILY_CAP) return { ok: false, error: capMessage };
  const started = await beginCron(db, now);
  if (started.ok) {
    // The cron row is reused, so a counter row records this attempt against the cap.
    const counter = await db.insertRun({ day: chicagoIsoDate(now), kind: "makenow" });
    if (counter !== null) await db.updateRun(counter, { status: "ready" });
  }
  return started;
}

const NO_TEST_LEFT = "No test is left to run today.";

/** What every kind of run reads before it picks a test. */
type Basis = { focus: ActiveFocus; /** The weekly review block for the system prompt, "" when the lists are empty. */ review: string; ev: Evidence; winnerHooks: string[]; recentHooks: string[] };

async function loadBasis(db: TodayDb, day: string, now: Date): Promise<Basis> {
  // A failed read of the review's lists means no lists, never a failed run.
  const [focus, topics] = await Promise.all([db.focus(day).catch(() => EMPTY_FOCUS), db.topics().catch(() => [])]);
  const { ev, ...hooks } = await db.evidence(now);
  // The control recipe and every candidate test never see a skipped hook; the page's tally keeps the full evidence.
  return { focus, review: reviewBlock(focus, topics), ev: evidenceWithoutSkipped(ev, focus), ...hooks };
}

type Writer = (slots: BriefSlotInput[]) => Promise<BriefOut[]>;

/** Asks Claude for one brief per slot. A test of the message fixes that slot's message. */
function briefWriter(caller: ToolCaller, { review, winnerHooks, recentHooks }: Basis, rules: string[]): Writer {
  return async (slots) => {
    const raw = await caller.call({
      system: briefSystemPrompt(rules, review),
      text: renderBriefTurn({ slots, winnerHooks, recentHooks }),
      tool: { name: BRIEF_TOOL_NAME, description: "Record one brief for each slot.", schema: briefToolSchema() },
      maxTokens: 6000,
    });
    const fixed = Object.fromEntries(slots.filter((s) => s.test.variable === "message").map((s) => [s.slot, s.test.value]));
    const parsed = briefOutputSchema(slots.map((s) => s.slot), fixed).safeParse(raw);
    if (!parsed.success) throw new Error(parsed.error.issues.map((i) => i.message).join(" "));
    return parsed.data.briefs;
  };
}

/** Clean-up after a failure: one that fails too is left for the next day's expiry. */
const quietly = (work: Promise<unknown>) => work.catch(() => undefined);

type Undo = { id: string; snapshot: IdeaSnapshot }[];

/** Puts rewritten ideas back, newest first, and records why the run failed. Never throws. */
async function failRun(db: TodayDb, runId: string, error: string, undo: Undo = []): Promise<void> {
  for (const { id, snapshot } of undo.reverse()) await quietly(db.restoreIdea(id, snapshot));
  await quietly(db.updateRun(runId, { status: "failed", error }));
}

/** A brief's idea rewrite, plus the brand gate's record and the pillar it confirmed. */
export type BriefPatch = ReturnType<typeof briefIdeaPatch> & { gate?: GateRecord; pillar?: string; topic?: string };

export const NO_BRAND_BRIEF = "None of today's briefs met the brand standard.";

/**
 * The brand gate on one brief: a check, one rewrite on a fail, a re-check. The gate's pillar must
 * be the pillar the brief was built on. Null means the brief is dropped; a gate error counts as a fail.
 */
export async function gateBrief(caller: ToolCaller, b: BriefOut, now: Date, topics?: Topic[]): Promise<{ brief: BriefOut; gate: GateRecord } | null> {
  const o = await gatePiece(caller, { format: "reel", fields: { title: b.title, hook: b.hook, say: b.say } }, { rewrite: true, topics });
  if (o.status !== "passed" || o.result.pillar !== b.message) return null;
  const say = Array.isArray(o.fields.say) ? o.fields.say : [String(o.fields.say)];
  const hook = String(o.fields.hook);
  if (say.length < SAY_MIN || say.length > SAY_MAX || hook.length > BRIEF_HOOK_MAX) return null;
  return { brief: { ...b, title: String(o.fields.title), hook, say }, gate: gateRecord(o.result, o.rewritten, now) };
}

const competitorInput = (c: CompetitorCandidate): CompetitorInput => ({
  username: c.username,
  caption: c.post.caption,
  hookText: c.post.hook_text,
  pushesBelief: c.post.pushes_belief,
  formatNote: c.post.format_note,
});

const copies = (b: BriefOut, c: CompetitorCandidate) => sharesCopiedRun([b.hook, ...b.say].join(" "), [c.post.caption, c.post.hook_text]);

const blankExperiment = { moment: "", status: "open", post_id: null, judge_at: null, verdict: null, judge_metrics: {}, judged_at: null, competitor_post_id: null } as const;

/** What a brief is about: an Inbox idea, that idea in a competitor's form, or a competitor's topic (no idea yet). */
type Subject = { from: "idea"; idea: IdeaLite } | { from: "form"; idea: IdeaLite; candidate: CompetitorCandidate } | { from: "topic"; candidate: CompetitorCandidate };
type Planned = { slot: number; test: Test; subject: Subject };
type Written = Planned & { brief: BriefOut };
type Gated = Written & { gate: GateRecord };

const ideaOf = (s: Subject) => (s.from === "topic" ? null : s.idea);
const candidateOf = (s: Subject) => (s.from === "idea" ? null : s.candidate);

function inputFor({ slot, test, subject }: Planned, control: Control): BriefSlotInput {
  const idea = ideaOf(subject);
  const candidate = candidateOf(subject);
  return {
    slot,
    test,
    held: control,
    idea: idea && { title: idea.title, hook: idea.hook, pillar: idea.pillar },
    moment: "",
    ...(candidate && { competitor: competitorInput(candidate) }),
  };
}

type Day = { ev: Evidence; control: Control; liveTests: LiveTest[]; ideas: IdeaLite[]; /** Variables today's live briefs already test. */ held: string[] };

/** Tests on Inbox ideas for the open slots, on variables nothing else today holds. */
function planIdeas(day: Day, slots: number[], ideas: IdeaLite[], held: string[]): Planned[] {
  const picked = pickDay(day.ev, day.liveTests, ideas.slice(0, slots.length).map((i) => i.id), held).slots;
  return picked.flatMap(({ test, ideaId }, k) => {
    const idea = ideas.find((i) => i.id === ideaId);
    return idea ? [{ slot: slots[k], test, subject: { from: "idea" as const, idea } }] : [];
  });
}

/** Slot 2 on a competitor's post, or null when it needs an Inbox idea and there is none. */
function planCompetitor({ ev, control, liveTests, ideas, held }: Day, candidate: CompetitorCandidate): Planned | null {
  const test = competitorTest(candidate.post, ev, control, liveTests, held);
  if (test.variable === "source") return { slot: 2, test, subject: { from: "topic", candidate } };
  return ideas[0] ? { slot: 2, test, subject: { from: "form", idea: ideas[0], candidate } } : null;
}

/** The competitor brief is picked first; the other slots then avoid its variable and its idea. */
function planDay(day: Day, missing: number[], candidate: CompetitorCandidate | null): Planned[] {
  const competitor = candidate && planCompetitor(day, candidate);
  if (!competitor) return planIdeas(day, missing, day.ideas, day.held);
  const taken = ideaOf(competitor.subject);
  const rest = planIdeas(day, missing.filter((s) => s !== 2), day.ideas.filter((i) => i !== taken), [...day.held, competitor.test.variable]);
  return [...rest, competitor];
}

async function writeAll(write: Writer, planned: Planned[], control: Control): Promise<Written[]> {
  if (planned.length === 0) return [];
  const briefs = await write(planned.map((p) => inputFor(p, control)));
  return planned.flatMap((p) => briefs.filter((b) => b.slot === p.slot).map((brief) => ({ ...p, brief })));
}

/** A brief that copies the competitor's words is written once more; if it still copies, slot 2 becomes a normal brief. */
async function withoutCopies(db: TodayDb, write: Writer, day: Day, written: Written[], now: Date): Promise<Written[]> {
  const isCopy = (w: Written) => {
    const candidate = candidateOf(w.subject);
    return candidate !== null && copies(w.brief, candidate);
  };
  const copied = written.find(isCopy);
  if (!copied) return written;
  const others = written.filter((w) => w !== copied);
  const again = await writeAll(write, [copied], day.control);
  if (!again.some(isCopy)) return [...others, ...again];

  const candidate = candidateOf(copied.subject);
  if (candidate) await db.markCompetitorBriefed(candidate.post.id, now.toISOString());
  const spare = day.ideas.filter((i) => !others.some((o) => ideaOf(o.subject) === i));
  const plain = planIdeas(day, [2], spare, [...day.held, ...others.map((o) => o.test.variable)]);
  return [...others, ...(await writeAll(write, plain, day.control))];
}

/**
 * A brief that does not pass the brand gate leaves its slot empty and its idea untouched. In parallel, so the gate
 * costs about one brief's two calls, not one per slot. Without the topic list the gate still checks; the ideas just
 * keep the topic they had.
 */
async function gateAll(db: TodayDb, caller: ToolCaller, written: Written[], now: Date): Promise<Gated[]> {
  const topics = await db.topics().catch(() => undefined);
  const checked = await Promise.all(written.map(async (w) => ({ w, passed: await gateBrief(caller, w.brief, now, topics) })));
  return checked.flatMap(({ w, passed }) => (passed ? [{ ...w, ...passed }] : []));
}

/** Rewrites the brief's idea and returns what it was. */
async function rewriteIdea(db: TodayDb, idea: IdeaLite, { brief, gate, test }: { brief: BriefOut; gate: GateRecord; test: Test }, control: Control, gone: string): Promise<Undo[number]> {
  await db.discardSharpen(idea.id);
  const patch = briefIdeaPatch(brief, test, control, idea.hook_alt ?? idea.hook);
  const snapshot = await db.patchIdea(idea.id, { ...patch, gate, pillar: brief.message, topic: gate.result.topic ?? undefined });
  if (snapshot === null) throw new Error(gone);
  return { id: idea.id, snapshot };
}

/** The recipe a competitor brief carries: the card's "Inspired by" line reads the multiple and thin flag as they were when it was made. */
const competitorRecipe = (c: CompetitorCandidate, test: Test): Record<string, string> => ({
  ...(test.value === NEW_FORMAT && c.post.format_note && { format_note: c.post.format_note }),
  competitor_multiple: c.multiple.toFixed(1),
  competitor_thin: c.thin ? "yes" : "",
});

async function storeBrief(db: TodayDb, { slot, test, subject, brief, gate }: Gated, { ev, control }: Day, now: Date): Promise<string> {
  const day = chicagoIsoDate(now);
  const store = (ideaId: string, title: string, rest: Pick<NewExperiment, "kind" | "reason" | "competitor_post_id">, extra: Record<string, string> = {}) =>
    db.insertExperiment({
      ...blankExperiment,
      idea_id: ideaId,
      day,
      slot,
      variable: test.variable,
      value: test.value,
      recipe: { ...recipeFor(test, control, brief.message, title), ...extra },
      ...rest,
    });

  if (subject.from === "idea") return store(subject.idea.id, subject.idea.title, { kind: "proposed", reason: renderReason(test, ev), competitor_post_id: null });

  const { candidate } = subject;
  const newIdea = async () => {
    const sourceId = await db.insertCompetitorSource(candidate, test.value);
    return { id: await db.insertMomentIdea(momentIdea(brief, test, control, sourceId, day), gate), title: brief.title };
  };
  const idea = subject.from === "form" ? subject.idea : await newIdea();
  const reason = competitorReason({ username: candidate.username, multiple: candidate.multiple, thin: candidate.thin, pushesBelief: candidate.post.pushes_belief }, test);
  const id = await store(idea.id, idea.title, { kind: "competitor", reason, competitor_post_id: candidate.post.id }, competitorRecipe(candidate, test));
  await db.markCompetitorBriefed(candidate.post.id, now.toISOString());
  return id;
}

/** Makes the day's missing briefs and returns how many. Throws when it cannot; `undo` collects the ideas it rewrote. */
async function makeDaily(db: TodayDb, caller: ToolCaller, runId: string, now: Date, undo: Undo): Promise<number> {
  const today = chicagoIsoDate(now);
  const live = await db.liveSlots(today);
  const missing = [1, 2].filter((slot) => !live.some((e) => e.slot === slot));
  if (missing.length === 0) {
    await db.updateRun(runId, { status: "ready" });
    return 0;
  }
  const candidate = missing.includes(2) ? await db.competitorCandidate(today, now) : null;
  const basis = await loadBasis(db, today, now);
  const ideas = await db.unclaimedInboxIdeas(missing.length + 1, basis.focus);
  const day: Day = { ev: basis.ev, control: controlRecipe(basis.ev), liveTests: await db.liveTests(), ideas, held: live.map((e) => e.variable) };

  const planned = planDay(day, missing, candidate);
  if (planned.length === 0 && ideas.length === 0) {
    await db.updateRun(runId, { status: "ready", error: EMPTY_INBOX });
    return 0;
  }
  if (planned.length === 0) throw new Error(NO_TEST_LEFT);

  const write = briefWriter(caller, basis, await db.activeRules());
  const written = await withoutCopies(db, write, day, await writeAll(write, planned, day.control), now);
  if (written.length === 0) throw new Error(NO_TEST_LEFT);
  const briefs = await gateAll(db, caller, written, now);
  if (briefs.length === 0) throw new Error(NO_BRAND_BRIEF);

  for (const b of briefs) {
    const idea = ideaOf(b.subject);
    if (idea) undo.push(await rewriteIdea(db, idea, b, day.control, "An idea changed while the briefs were made. Try again."));
  }
  let last: string | null = null;
  for (const b of briefs) last = await storeBrief(db, b, day, now);

  // A slot left empty for want of an Inbox idea keeps the run retryable by Make now.
  const short = ideas.length === 0 && briefs.length < missing.length;
  await db.updateRun(runId, { status: "ready", experiment_id: last, ...(short && { error: EMPTY_INBOX }) });
  return briefs.length;
}

/**
 * The cron's body: two briefs. Slot 2 goes to a fresh popular competitor post when there
 * is one (slice 6); the rest come from the Inbox. Writes the run row; never throws.
 */
export async function runDaily(db: TodayDb, caller: ToolCaller, runId: string, now: Date): Promise<{ made: number; error: string | null }> {
  const undo: Undo = [];
  try {
    return { made: await makeDaily(db, caller, runId, now, undo), error: null };
  } catch (e) {
    const error = messageOf(e);
    await failRun(db, runId, error, undo);
    return { made: 0, error };
  }
}

/** The cron's entry: take the run, then make the briefs. */
export async function generateDaily(db: TodayDb, caller: ToolCaller, now: Date): Promise<{ made: number; error: string | null }> {
  const started = await beginCron(db, now);
  if (!started.ok) return { made: 0, error: null };
  return runDaily(db, caller, started.runId, now);
}

async function onDemandCheck(db: TodayDb, now: Date): Promise<string | null> {
  const used = await db.countRunsSince(chicagoDayStart(now).toISOString());
  return used >= TODAY_DAILY_CAP ? capMessage : null;
}

export async function startMoment(db: TodayDb, moment: string, now: Date): Promise<Started> {
  if (moment.trim() === "") return { ok: false, error: "Say what is happening today." };
  const day = chicagoIsoDate(now);
  if ((await db.liveSlots(day)).some((e) => e.slot === 3)) return { ok: false, error: "Today already has a moment brief. Skip it first." };
  const cap = await onDemandCheck(db, now);
  if (cap) return { ok: false, error: cap };
  const id = await db.insertRun({ day, kind: "moment" });
  return id === null ? { ok: false, error: "Something went wrong." } : { ok: true, runId: id };
}

export async function runMoment(db: TodayDb, caller: ToolCaller, runId: string, moment: string, now: Date): Promise<void> {
  try {
    const day = chicagoIsoDate(now);
    const text = moment.trim();
    const basis = await loadBasis(db, day, now);
    const pick = pickMoment(basis.ev, await db.liveTests(), (await db.liveSlots(day)).map((e) => e.variable));
    if (!pick) throw new Error(NO_TEST_LEFT);
    const { test, control } = pick;
    const [draft] = await briefWriter(caller, basis, await db.activeRules())([{ slot: 3, test, held: control, idea: null, moment: text }]);
    const passed = await gateBrief(caller, draft, now, await db.topics().catch(() => undefined));
    if (!passed) throw new Error("The brief did not meet the brand standard. Try a different moment.");
    const { brief, gate } = passed;
    const sourceId = await db.insertMomentSource(text, day);
    const ideaId = await db.insertMomentIdea(momentIdea(brief, test, control, sourceId, day), gate);
    const id = await db.insertExperiment({
      ...blankExperiment,
      idea_id: ideaId,
      day,
      slot: 3,
      kind: "moment",
      moment: text,
      variable: test.variable,
      value: test.value,
      recipe: recipeFor(test, control, brief.message, brief.title),
      reason: renderReason(test, basis.ev),
    });
    await db.updateRun(runId, { status: "ready", experiment_id: id });
  } catch (e) {
    await failRun(db, runId, messageOf(e));
  }
}

export async function swapTest(db: TodayDb, experimentId: string, now: Date): Promise<Started> {
  const e = await db.getExperiment(experimentId);
  if (!e) return { ok: false, error: "That brief was not found." };
  if (e.status !== "open") return { ok: false, error: "Only an unposted brief can be swapped." };
  const cap = await onDemandCheck(db, now);
  if (cap) return { ok: false, error: cap };
  const id = await db.insertRun({ day: chicagoIsoDate(now), kind: "swap" });
  return id === null ? { ok: false, error: "Something went wrong." } : { ok: true, runId: id };
}

const isCompetitorTopic = (e: ExperimentRow) => e.kind === "competitor" && e.variable === "source";

/** The idea a swapped brief is about. A competitor topic brief swaps to a fresh Inbox idea: keeping their topic under a new test would change two things. */
async function swapIdea(db: TodayDb, old: ExperimentRow, focus: ActiveFocus): Promise<IdeaLite> {
  const isTopic = isCompetitorTopic(old);
  const idea = isTopic ? (await db.unclaimedInboxIdeas(1, focus))[0] : await db.idea(old.idea_id);
  if (!idea) throw new Error(isTopic ? `${EMPTY_INBOX}. Add an idea, then swap.` : "The idea is gone.");
  return idea;
}

async function makeSwap(db: TodayDb, caller: ToolCaller, experimentId: string, now: Date, undo: Undo): Promise<void> {
  const old = await db.getExperiment(experimentId);
  if (old?.status !== "open") throw new Error("That brief changed. Reload and try again.");
  const leftBehind = isCompetitorTopic(old) ? old.idea_id : null;
  const day = chicagoIsoDate(now);
  const basis = await loadBasis(db, day, now);
  const idea = await swapIdea(db, old, basis.focus);
  const held = new Set<string>((await db.liveSlots(day)).map((e) => e.variable));
  const control = controlRecipe(basis.ev);
  const test = candidateTests(basis.ev, control, await db.liveTests()).find((t) => !held.has(t.variable));
  if (!test) throw new Error("No other test is left to run today.");
  const write = briefWriter(caller, basis, await db.activeRules());
  const [draft] = await write([{ slot: old.slot, test, held: control, idea: { title: idea.title, hook: idea.hook, pillar: idea.pillar }, moment: old.moment }]);
  const passed = await gateBrief(caller, draft, now, await db.topics().catch(() => undefined));
  if (!passed) throw new Error("The new brief did not meet the brand standard. Try again.");
  undo.push(await rewriteIdea(db, idea, { ...passed, test }, control, "The idea changed while the brief was made. Try again."));
  // Rewritten in place: one write, so a failure leaves the old brief exactly as it was.
  await db.updateExperiment(old.id, {
    variable: test.variable,
    value: test.value,
    recipe: recipeFor(test, control, passed.brief.message, idea.title),
    reason: renderReason(test, basis.ev),
    ...(old.kind === "competitor" && { kind: "proposed", competitor_post_id: null, idea_id: idea.id }),
  });
  if (leftBehind) await db.returnToInbox(leftBehind);
}

/** A new test on the same idea, on a variable no live slot holds. The brief is rewritten in place. */
export async function runSwap(db: TodayDb, caller: ToolCaller, runId: string, experimentId: string, now: Date): Promise<void> {
  const undo: Undo = [];
  try {
    await makeSwap(db, caller, experimentId, now, undo);
    await db.updateRun(runId, { status: "ready", experiment_id: experimentId });
  } catch (e) {
    await failRun(db, runId, messageOf(e), undo);
  }
}

export async function skipBrief(db: TodayDb, experimentId: string): Promise<{ error: string | null }> {
  const e = await db.getExperiment(experimentId);
  if (!e) return { error: "That brief was not found." };
  if (e.status !== "open") return { error: "Only an unposted brief can be skipped." };
  await db.updateExperiment(e.id, { status: "skipped" });
  await db.returnToInbox(e.idea_id);
  return { error: null };
}
