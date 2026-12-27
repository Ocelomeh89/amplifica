import { chicagoIsoDate } from "@/features/content/engine/best-times";
import {
  DISCOVERY_HOPS,
  DISCOVERY_MIN_RUN_USD,
  OWN_INSTAGRAM_USERNAME,
  SAMPLE_MAX_CANDIDATES,
  SIZE_MAX_PROFILES,
  budgetLeft,
  followerCountIsFresh,
  followersLine,
  isLapsed,
  newCandidates,
  nextRunKind,
  slotsFree,
  sizeOutcome,
  type CandidateOutcome,
  type DiscoveryRunKind,
  type SampleReel,
} from "@/features/content/engine/discovery";
import { PROFILE_ACTOR, SEARCH_ACTOR, SEARCH_PHRASES, mapProfileItems, mapSampleItems, mapSearchItems, profilesInput, reelsInput, searchInput } from "@/features/content/engine/discovery-items";
import { RUN_STALE_HOURS } from "@/features/content/engine/competitors";
import { weekStartOf } from "@/features/content/engine/review";
import { APIFY_ACTOR, type ApifyClient } from "../pulls/apify";
import type { CreatorRow } from "../competitors/competitors";

import {
  ACTIVE_WINDOW_DAYS,
  DECLINE_REASONS_IN_PROMPT,
  DROPPED_OUTCOMES,
  FIND_NOW_DAILY_CAP,
  bestReels,
  JUDGE_MAX_ATTEMPTS,
  isActive,
  popularCount,
  rankFits,
} from "@/features/content/engine/discovery";
import { JUDGE_TOOL, judgeOutcome, judgeSchema, judgeSystemPrompt, judgeToolSchema, quotesAreReal, renderJudgeTurn } from "@/features/content/engine/discovery-judge";
import type { ToolCaller } from "../claude";
import { DAY, MINUTE } from "../job";
import { messageOf } from "@/shared/guards";

// Slice C: the creator-discovery flow. The candidate row is the state machine: every
// candidate carries an outcome and each call moves whatever is ready one step.

export type CandidateRow = {
  id: string;
  username: string;
  outcome: CandidateOutcome;
  reason: string;
  found_via: string;
  followers: number | null;
  own_followers: number | null;
  bio: string;
  sample: SampleReel[];
  reader: "" | "daniel" | "stephen" | "neither";
  confidence: number | null;
  evidence: string[];
  popular_count: number;
  attempts: number;
  looked_at: string;
};

export type DiscoveryRunRow = {
  id: string;
  week_start: string;
  kind: DiscoveryRunKind;
  /** A gather run holds its search phrase in `usernames[0]`. */
  apify_run_id: string;
  usernames: string[];
  status: "pending" | "ready" | "failed";
  error: string;
  cap_usd: number;
  cost_usd: number | null;
  own_followers: number | null;
  items: number | null;
  started_at: string;
  finished_at: string | null;
};

export interface DiscoveryDb {
  /** Every status. */
  creators(): Promise<(CreatorRow & { suggested_at: string | null })[]>;
  candidates(outcomes: CandidateOutcome[]): Promise<CandidateRow[]>;
  candidatesByUsername(usernames: string[]): Promise<CandidateRow[]>;
  /** Insert, or overwrite an existing row for the username. */
  upsertCandidates(rows: (Partial<CandidateRow> & { username: string; outcome: CandidateOutcome })[], at: string): Promise<void>;
  /** Writes only while the row still has `expect` as its outcome. False when it moved. */
  setCandidate(id: string, expect: CandidateOutcome, patch: Partial<CandidateRow>, at: string): Promise<boolean>;
  runsForWeek(weekStart: string): Promise<DiscoveryRunRow[]>;
  pendingRuns(): Promise<DiscoveryRunRow[]>;
  insertRun(row: Omit<DiscoveryRunRow, "id" | "finished_at" | "cost_usd" | "own_followers" | "error">): Promise<string>;
  updateRun(id: string, patch: Partial<DiscoveryRunRow>): Promise<void>;
  /** Inserts the creator as `suggested`. False when the username already exists. */
  suggest(username: string, at: string): Promise<boolean>;
  /** Deletes the creator row while it is still `suggested`; sets the candidate to `lapsed`. */
  lapse(creatorId: string, username: string, at: string): Promise<void>;
  /** Suggested to watching or declined. False when the row is no longer `suggested`. */
  decide(creatorId: string, to: "watching" | "declined", reason: string, at: string): Promise<boolean>;
  declines(limit: number): Promise<{ username: string; bio: string; reason: string }[]>;
  logCall(trigger: "cron" | "routine" | "button", note: string, at: string): Promise<void>;
  callsSince(trigger: "button", since: string): Promise<number>;
}

export type OwnCount = { followers: number; day: string } | null;

// ---- Runs: lapse, collect, start ----

const HOUR = 3_600_000;
/** A claimed run row with no Apify id older than this never started. */
const UNSTARTED_MINUTES = 15;
export const OWN_UNKNOWN_NOTE = "Discovery did not run: your follower count could not be read.";
export const WAITING_NOTE = "Three suggestions are waiting, so nothing was searched.";

/** Lapses every suggestion Miguel left unanswered for over 4 weeks: the creator row goes, the candidate says why. */
export async function lapseStale(db: DiscoveryDb, now: Date): Promise<number> {
  let lapsed = 0;
  for (const c of await db.creators()) {
    if (c.status !== "suggested" || !c.suggested_at || !isLapsed(c.suggested_at, now)) continue;
    await db.lapse(c.id, c.username, now.toISOString());
    lapsed += 1;
  }
  return lapsed;
}

/** The stored count when fresh, else the newest `own_followers` a run read this week, else unknown. */
function ownFollowers(own: OwnCount, runs: DiscoveryRunRow[], now: Date): number | null {
  if (own && followerCountIsFresh(own.day, chicagoIsoDate(now))) return own.followers;
  const read = runs.filter((r) => r.own_followers !== null).sort((a, b) => b.started_at.localeCompare(a.started_at))[0];
  return read?.own_followers ?? null;
}

/** Sizes every `gathered` candidate whose follower count is known. `attempted`: a size run already tried to read the rest. */
async function sizeGathered(db: DiscoveryDb, own: number, now: Date, attempted: boolean): Promise<void> {
  const at = now.toISOString();
  for (const c of await db.candidates(["gathered"])) {
    if (c.followers === null && !attempted) continue;
    const outcome = sizeOutcome(c.followers, own);
    if (outcome === "sized") await db.setCandidate(c.id, "gathered", { outcome, own_followers: own }, at);
    else if (outcome === "out_of_band" && c.followers !== null) await db.setCandidate(c.id, "gathered", { outcome, own_followers: own, reason: `${followersLine(c.followers, own).replace(", ", " is ")}; the band is 2x to 20x` }, at);
    else await db.setCandidate(c.id, "gathered", { outcome, own_followers: own, reason: "No follower count (private or gone)" }, at);
  }
}

type CollectOut = { collected: number; failed: number; errors: string[]; note: string | null };

/** What reading one pending run came to. `retry` leaves it pending for the next call and reports why. */
type RunOutcome =
  | { result: "waiting" }
  | { result: "failed"; error: string }
  | { result: "retry"; error: string }
  | { result: "ready"; items: number; costUsd: number | null; ownRead: number | null };

/** Stores a run's items; returns Miguel's own follower count when the run read it. */
async function collectItems(db: DiscoveryDb, r: DiscoveryRunRow, items: unknown[], now: Date): Promise<number | null> {
  switch (r.kind) {
    case "gather":
      await collectGather(db, items, r.usernames[0] ?? "", now);
      return null;
    case "size":
      return collectSize(db, items, r.usernames, now);
    case "sample":
      await collectSample(db, items, r.usernames, now);
      return null;
  }
}

async function readRun(db: DiscoveryDb, apify: ApifyClient, r: DiscoveryRunRow, now: Date): Promise<RunOutcome> {
  const age = now.getTime() - new Date(r.started_at).getTime();
  const isStale = age > RUN_STALE_HOURS * HOUR;
  // Claimed, but Apify was never started (the process died between the insert and the call).
  if (!r.apify_run_id) return age > UNSTARTED_MINUTES * MINUTE ? { result: "failed", error: "never started" } : { result: "waiting" };
  try {
    const state = await apify.getRun(r.apify_run_id);
    if (state.status === "pending") return isStale ? { result: "failed", error: "timed out" } : { result: "waiting" };
    if (state.status === "failed") return { result: "failed", error: state.error || "failed" };
    if (!state.datasetId) return { result: "failed", error: "the run returned no dataset" };
    const items = await apify.datasetItems(state.datasetId);
    return { result: "ready", items: items.length, costUsd: state.costUsd, ownRead: await collectItems(db, r, items, now) };
  } catch (e) {
    console.error("content discovery run", r.apify_run_id, messageOf(e));
    // Unreadable for 48 hours: it fails and stops blocking the week.
    return isStale ? { result: "failed", error: `timed out (${messageOf(e)})` } : { result: "retry", error: `run ${r.apify_run_id}: ${messageOf(e)}` };
  }
}

/** Reads every pending discovery run once. A run that cannot be read stays pending and is reported in `errors`. */
export async function collectDiscoveryRuns(db: DiscoveryDb, apify: ApifyClient, a: { now: Date; own: OwnCount }): Promise<CollectOut> {
  const out: CollectOut = { collected: 0, failed: 0, errors: [], note: null };
  const finished_at = a.now.toISOString();
  let sizeRead = false;
  for (const r of await db.pendingRuns()) {
    const outcome = await readRun(db, apify, r, a.now);
    try {
      switch (outcome.result) {
        case "waiting":
          break;
        case "retry":
          out.errors.push(outcome.error);
          break;
        case "failed":
          await db.updateRun(r.id, { status: "failed", error: outcome.error, finished_at });
          out.failed += 1;
          break;
        case "ready":
          sizeRead ||= r.kind === "size";
          await db.updateRun(r.id, { status: "ready", finished_at, items: outcome.items, cost_usd: outcome.costUsd, ...(outcome.ownRead !== null && { own_followers: outcome.ownRead }) });
          out.collected += 1;
      }
    } catch (e) {
      console.error("content discovery run", r.apify_run_id, messageOf(e));
      out.errors.push(`run ${r.apify_run_id}: ${messageOf(e)}`);
    }
  }
  const week = await db.runsForWeek(weekStartOf(a.now));
  const own = ownFollowers(a.own, week, a.now);
  const attempted = sizeRead || week.some((r) => r.kind === "size" && r.status === "ready");
  if (own !== null) await sizeGathered(db, own, a.now, attempted);
  else if (attempted && (await db.candidates(["gathered"])).length > 0) out.note = OWN_UNKNOWN_NOTE;
  return out;
}

async function collectGather(db: DiscoveryDb, items: unknown[], phrase: string, now: Date): Promise<void> {
  const rows = mapSearchItems(items, phrase);
  const creators = new Set((await db.creators()).map((c) => c.username));
  const memory = new Map((await db.candidatesByUsername(rows.map((r) => r.username))).map((c) => [c.username, { outcome: c.outcome, looked_at: c.looked_at }]));
  const fresh = new Map(newCandidates(rows.map((r) => ({ username: r.username, found_via: r.found_via })), { creators, memory }, now).map((c) => [c.username, c]));
  const at = now.toISOString();
  const upserts = rows
    .filter((r) => fresh.has(r.username))
    .map((r) =>
      r.isPrivate
        ? { username: r.username, outcome: "unreadable" as const, reason: "Private account", found_via: r.found_via, followers: r.followers }
        : { username: r.username, outcome: "gathered" as const, found_via: r.found_via, followers: r.followers },
    );
  // The same account can come back from two phrases; the first wins.
  const seen = new Set<string>();
  const unique = upserts.filter((u) => (seen.has(u.username) ? false : (seen.add(u.username), true)));
  if (unique.length > 0) await db.upsertCandidates(unique, at);
}

/** Writes followers and bio to the profiled candidates; returns Miguel's own count when the run read it. */
async function collectSize(db: DiscoveryDb, items: unknown[], usernames: string[], now: Date): Promise<number | null> {
  const at = now.toISOString();
  const profiles = new Map(mapProfileItems(items).map((p) => [p.username, p]));
  const mine = profiles.get(OWN_INSTAGRAM_USERNAME)?.followers ?? null;
  for (const c of await db.candidatesByUsername(usernames.filter((u) => u !== OWN_INSTAGRAM_USERNAME))) {
    const p = profiles.get(c.username);
    if (!p) continue;
    if (p.isPrivate) await db.setCandidate(c.id, c.outcome, { outcome: "unreadable", reason: "Private account", followers: p.followers, bio: p.bio }, at);
    else await db.setCandidate(c.id, c.outcome, { followers: p.followers, bio: p.bio }, at);
  }
  return mine;
}

async function collectSample(db: DiscoveryDb, items: unknown[], usernames: string[], now: Date): Promise<void> {
  const at = now.toISOString();
  const samples = mapSampleItems(items, usernames);
  for (const c of await db.candidatesByUsername(usernames)) {
    const sample = samples.get(c.username) ?? [];
    if (sample.length === 0) await db.setCandidate(c.id, "sized", { outcome: "quiet", reason: "No Reels found", sample: [] }, at);
    else await db.setCandidate(c.id, "sized", { outcome: "sampled", sample }, at);
  }
}

type Launch = { kind: DiscoveryRunKind; actorId: string; body: Record<string, unknown>; usernames: string[]; cap: number };

/**
 * A run is claimed by inserting its row before Apify is called, under a unique index: of two racing starts, the second
 * fails here and starts nothing. A start that fails after claiming marks its row failed with no cap to count.
 */
async function launch(db: DiscoveryDb, apify: ApifyClient, { kind, actorId, body, usernames, cap }: Launch, now: Date): Promise<void> {
  const at = now.toISOString();
  const id = await db.insertRun({ week_start: weekStartOf(now), status: "pending", items: null, started_at: at, kind, apify_run_id: "", usernames, cap_usd: cap });
  try {
    const { runId } = await apify.startActor({ actorId, body, maxTotalChargeUsd: cap });
    await db.updateRun(id, { apify_run_id: runId });
  } catch (e) {
    await db.updateRun(id, { status: "failed", error: messageOf(e), finished_at: at, cap_usd: 0 }).catch(() => undefined);
    throw e;
  }
}

function gatherLaunches(left: number): Launch[] {
  const n = Math.min(SEARCH_PHRASES.length, Math.floor(left / DISCOVERY_MIN_RUN_USD));
  const cap = Math.floor((left / n) * 100) / 100;
  return SEARCH_PHRASES.slice(0, n).map((phrase) => ({ kind: "gather", actorId: SEARCH_ACTOR, body: searchInput(phrase), usernames: [phrase], cap }));
}

const sizeLaunch = (profiles: string[], cap: number): Launch => ({ kind: "size", actorId: PROFILE_ACTOR, body: profilesInput(profiles), usernames: profiles, cap });

function sampleLaunch(sized: CandidateRow[], ownName: string[], week: DiscoveryRunRow[], cap: number): Launch {
  const toSample = [...sized].sort((x, y) => (x.followers ?? 0) - (y.followers ?? 0)).slice(0, SAMPLE_MAX_CANDIDATES);
  // The judge reads the bio, and a search row has none: profile the accounts about to be sampled first, once.
  const profiled = new Set(week.filter((r) => r.kind === "size").flatMap((r) => r.usernames));
  const bioless = toSample.filter((c) => c.bio === "" && !profiled.has(c.username)).map((c) => c.username);
  if (bioless.length > 0) return sizeLaunch([...ownName, ...bioless], cap);
  const usernames = toSample.map((c) => c.username);
  return { kind: "sample", actorId: APIFY_ACTOR, body: reelsInput(usernames), usernames, cap };
}

async function nextLaunches(db: DiscoveryDb, a: { now: Date; force: boolean; own: OwnCount }, week: DiscoveryRunRow[], left: number): Promise<Launch[]> {
  const ownName = ownFollowers(a.own, week, a.now) === null ? [OWN_INSTAGRAM_USERNAME] : [];
  const gathered = await db.candidates(["gathered"]);
  const sized = await db.candidates(["sized"]);
  const canGather = a.force || chicagoIsoDate(a.now) === weekStartOf(a.now);
  const plan = { gathered: gathered.length, sized: sized.length, ranThisWeek: week.map((r) => r.kind), hops: DISCOVERY_HOPS, canGather };
  const unread = gathered.filter((c) => c.followers === null).map((c) => c.username);
  const profiles = [...ownName, ...unread.slice(0, SIZE_MAX_PROFILES - 1)];
  const planned = nextRunKind(plan);
  // Nobody to read (every gathered row has its count and Miguel's is known): sizing needs no run, so go on.
  const kind = planned === "size" && profiles.length === 0 ? nextRunKind({ ...plan, gathered: 0 }) : planned;
  switch (kind) {
    case null:
      return [];
    case "gather":
      return gatherLaunches(left);
    case "size":
      return [sizeLaunch(profiles, left)];
    case "sample":
      return [sampleLaunch(sized, ownName, week, left)];
  }
}

/**
 * Starts the one next run, if any. Nothing starts while a discovery run is pending, while three
 * suggestions wait, or when this week's dollar is spent. A gather starts on Monday or when forced;
 * a size or sample run follows on any day.
 */
export async function startNextRun(db: DiscoveryDb, apify: ApifyClient, a: { now: Date; force: boolean; own: OwnCount }): Promise<{ started: DiscoveryRunKind | null; note: string | null }> {
  try {
    if ((await db.pendingRuns()).length > 0) return { started: null, note: null };
    const waiting = (await db.creators()).filter((c) => c.status === "suggested").length;
    if (slotsFree(waiting) === 0) return { started: null, note: WAITING_NOTE };
    const week = await db.runsForWeek(weekStartOf(a.now));
    const left = budgetLeft(week);
    if (left < DISCOVERY_MIN_RUN_USD) return { started: null, note: "This week's search budget is used." };
    const launches = await nextLaunches(db, a, week, left);
    for (const l of launches) await launch(db, apify, l, a.now);
    return { started: launches[0]?.kind ?? null, note: null };
  } catch (e) {
    console.error("content discovery start", messageOf(e));
    return { started: null, note: `Could not start a search: ${messageOf(e)}` };
  }
}

// ---- Judging, suggesting, deciding ----

export const JUDGE_SECONDS = 45;
export const DISCOVERY_RESERVE_SECONDS = 20;
const NO_ROOM_REASON = "Passed, but ranked below this week's suggestions";

export type DiscoveryReport = {
  stage: "idle" | "waiting_on_apify" | "judging" | "done";
  started: DiscoveryRunKind | null;
  judged: number;
  suggested: number;
  dropped: number;
  note: string;
};

type CandidatePatch = Parameters<DiscoveryDb["setCandidate"]>[2];

const unusable = (c: CandidateRow): CandidatePatch => {
  const attempts = c.attempts + 1;
  return attempts >= JUDGE_MAX_ATTEMPTS ? { outcome: "unreadable", reason: "The judge gave no usable answer", attempts } : { attempts };
};

/** What the judge makes of one active candidate. Throws when Claude cannot be reached. */
async function judge(db: DiscoveryDb, caller: ToolCaller, c: CandidateRow): Promise<CandidatePatch> {
  const captions = c.sample.map((r) => r.caption);
  const raw = await caller.call({
    system: judgeSystemPrompt(),
    text: renderJudgeTurn({ username: c.username, bio: c.bio, captions, declines: await db.declines(DECLINE_REASONS_IN_PROMPT) }),
    tool: { name: JUDGE_TOOL, description: "Record whether this creator's audience matches Miguel's readers.", schema: judgeToolSchema() },
    maxTokens: 1000,
  });
  const answer = judgeSchema.safeParse(raw);
  if (!answer.success || !quotesAreReal(answer.data.evidence, captions)) return unusable(c);
  const { reader, confidence, evidence, matches_decline, reason } = answer.data;
  const outcome = judgeOutcome(answer.data);
  return { outcome, reader, confidence, evidence, reason: outcome === "matched_decline" ? `Matches a reason you gave: ${matches_decline}` : reason, popular_count: popularCount(c.sample) };
}

function quietPatch(c: CandidateRow, now: Date): CandidatePatch {
  const since = now.getTime() - ACTIVE_WINDOW_DAYS * DAY;
  const recent = c.sample.filter((r) => Date.parse(r.posted_at) >= since).length;
  return { outcome: "quiet", reason: `${recent} Reels in the last 30 days; it takes 4` };
}

/**
 * Judges `sampled` candidates, smallest first, while there is time. A quiet account (under 4 Reels
 * in 30 days) costs no Claude call. An unusable answer or invented quote is one attempt; the second
 * attempt (on a later call) makes the candidate unreadable.
 */
export async function judgeSampled(db: DiscoveryDb, caller: ToolCaller, a: { now: Date; timeLeft: () => number }): Promise<{ judged: number; dropped: number }> {
  const at = a.now.toISOString();
  const rows = (await db.candidates(["sampled"])).sort((x, y) => (x.followers ?? 0) - (y.followers ?? 0));
  const outcomes: string[] = [];
  for (const c of rows) {
    if (a.timeLeft() < JUDGE_SECONDS + DISCOVERY_RESERVE_SECONDS) break;
    // An outage or a bad key is not the candidate's fault: leave it as it was and stop for this call.
    const patch = isActive(c.sample, a.now)
      ? await judge(db, caller, c).catch((e: unknown) => {
          console.error("content discovery judge", c.username, messageOf(e));
          return null;
        })
      : quietPatch(c, a.now);
    if (!patch) break;
    await db.setCandidate(c.id, "sampled", patch, at);
    if (patch.outcome) outcomes.push(patch.outcome);
  }
  return { judged: outcomes.length, dropped: outcomes.filter((o) => o !== "fit").length };
}

/**
 * Turns the week's fits into suggestions, best first, into the free slots. Waits until every sampled
 * candidate is judged and no sample run is pending. Whatever passed but found no slot is `no_room`.
 */
export async function suggestFits(db: DiscoveryDb, now: Date): Promise<{ suggested: number; dropped: number }> {
  const none = { suggested: 0, dropped: 0 };
  if ((await db.candidates(["sampled"])).length > 0) return none;
  if ((await db.pendingRuns()).some((r) => r.kind === "sample")) return none;
  const fits = await db.candidates(["fit"]);
  if (fits.length === 0) return none;
  const at = now.toISOString();
  let suggested = 0;
  let dropped = 0;
  const open = async (c: CandidateRow, reason: string) => {
    await db.setCandidate(c.id, "fit", { outcome: "no_room", reason }, at);
    dropped += 1;
  };
  const taken = new Set((await db.creators()).map((c) => c.username));
  const ranked = rankFits(fits.filter((c) => !taken.has(c.username)).map((c) => ({ ...c, confidence: c.confidence ?? 0 })));
  for (const c of fits.filter((c) => taken.has(c.username))) await open(c, "You added it yourself first");
  for (const c of ranked) {
    const waiting = (await db.creators()).filter((x) => x.status === "suggested").length;
    if (slotsFree(waiting) === 0) {
      await open(c, NO_ROOM_REASON);
      continue;
    }
    if (await db.suggest(c.username, at)) {
      await db.setCandidate(c.id, "fit", { outcome: "suggested" }, at);
      suggested += 1;
    } else await open(c, "You added it yourself first");
  }
  return { suggested, dropped };
}

/** The one line that says what a call did, most important first. */
function noteFor(report: DiscoveryReport, collected: CollectOut, startNote: string | null): string {
  if (collected.note !== null) return collected.note;
  if (collected.errors.length > 0) return `Could not read an Apify run: ${collected.errors[0]}`;
  if (report.judged > 0 || report.suggested > 0) return `Looked at ${report.judged} accounts, suggested ${report.suggested}.`;
  if (startNote !== null) return startNote;
  if (report.started) return `Started the ${report.started} run.`;
  return report.stage === "waiting_on_apify" ? "Waiting on Apify." : "Nothing to do.";
}

/** Lapse, collect, start the next run, judge, suggest. `caller` null skips judging and suggesting (the cron). */
export async function advanceDiscovery(
  db: DiscoveryDb,
  apify: ApifyClient,
  caller: ToolCaller | null,
  a: { now: Date; force: boolean; own: OwnCount; trigger: "cron" | "routine" | "button"; timeLeft: () => number; /** The trigger to log the result under; null logs nothing (the button logged its click). */ logAs?: "cron" | "routine" | "button" | null },
): Promise<DiscoveryReport> {
  const report: DiscoveryReport = { stage: "idle", started: null, judged: 0, suggested: 0, dropped: 0, note: "" };
  try {
    await lapseStale(db, a.now);
    const collected = await collectDiscoveryRuns(db, apify, { now: a.now, own: a.own });
    const start = await startNextRun(db, apify, { now: a.now, force: a.force, own: a.own });
    report.started = start.started;
    let judgedHere = false;
    if (caller) {
      const j = await judgeSampled(db, caller, a);
      report.judged = j.judged;
      judgedHere = j.judged > 0;
      const s = await suggestFits(db, a.now);
      report.suggested = s.suggested;
      report.dropped = j.dropped + s.dropped;
      if (s.suggested + s.dropped > 0) judgedHere = true;
    }
    const sampledLeft = (await db.candidates(["sampled"])).length;
    if ((await db.pendingRuns()).length > 0) report.stage = "waiting_on_apify";
    else if (sampledLeft > 0) report.stage = "judging";
    else if (judgedHere) report.stage = "done";
    report.note = noteFor(report, collected, start.note);
  } catch (e) {
    console.error("content discovery", messageOf(e));
    report.note = `Discovery stopped: ${messageOf(e)}`;
  }
  try {
    const logAs = a.logAs === undefined ? a.trigger : a.logAs;
    if (logAs) await db.logCall(logAs, report.note, a.now.toISOString());
  } catch (e) {
    console.error("content discovery log", messageOf(e));
  }
  return report;
}

/** Moves a suggestion to watching. The write is conditional, so a double click or a lapse answers "gone". */
export async function addSuggestion(db: DiscoveryDb, creatorId: string, now: Date): Promise<{ error: string | null }> {
  return (await db.decide(creatorId, "watching", "", now.toISOString())) ? { error: null } : { error: "That suggestion is gone." };
}

export async function declineSuggestion(db: DiscoveryDb, creatorId: string, reason: string, now: Date): Promise<{ error: string | null }> {
  const why = reason.trim().slice(0, 200);
  if (why === "") return { error: "Say why, so later suggestions improve." };
  return (await db.decide(creatorId, "declined", why, now.toISOString())) ? { error: null } : { error: "That suggestion is gone." };
}

// ---- The Creators page ----

export type SuggestionCard = {
  creatorId: string;
  username: string;
  followersLine: string;
  reader: "daniel" | "stephen";
  reason: string;
  evidence: string[];
  best: { url: string; multiple: number }[];
  foundVia: string;
};
export type DroppedRow = { username: string; outcome: CandidateOutcome; reason: string; lookedAt: string };
export type DiscoveryPage = {
  suggestions: SuggestionCard[];
  dropped: DroppedRow[];
  lastNote: { note: string; at: string } | null;
  findLeftToday: number;
};

const DROPPED_SHOWN = 50;

/**
 * One card per waiting suggestion (oldest first), joined to its candidate by username, and the
 * accounts looked at and set aside, newest first. An account Miguel has since added by hand is
 * a creator, so it leaves the dropped list.
 */
export function buildDiscoveryPage(a: {
  creators: (CreatorRow & { suggested_at: string | null })[];
  candidates: CandidateRow[];
  lastCall: { note: string; at: string } | null;
  buttonCallsToday: number;
}): DiscoveryPage {
  const byName = new Map(a.candidates.map((c) => [c.username, c]));
  const known = new Set(a.creators.map((c) => c.username));
  const suggestions = a.creators
    .filter((c) => c.status === "suggested")
    .sort((x, y) => (x.suggested_at ?? "").localeCompare(y.suggested_at ?? ""))
    .flatMap((c): SuggestionCard[] => {
      const cand = byName.get(c.username);
      if (!cand || (cand.reader !== "daniel" && cand.reader !== "stephen")) return [];
      return [
        {
          creatorId: c.id,
          username: c.username,
          followersLine: cand.followers !== null && cand.own_followers !== null ? followersLine(cand.followers, cand.own_followers) : "",
          reader: cand.reader,
          reason: cand.reason,
          evidence: cand.evidence,
          best: bestReels(cand.sample),
          foundVia: cand.found_via,
        },
      ];
    });
  const dropped = a.candidates
    .filter((c) => DROPPED_OUTCOMES.includes(c.outcome) && !known.has(c.username))
    .sort((x, y) => y.looked_at.localeCompare(x.looked_at))
    .slice(0, DROPPED_SHOWN)
    .map((c) => ({ username: c.username, outcome: c.outcome, reason: c.reason, lookedAt: c.looked_at }));
  return { suggestions, dropped, lastNote: a.lastCall, findLeftToday: Math.max(0, FIND_NOW_DAILY_CAP - a.buttonCallsToday) };
}
