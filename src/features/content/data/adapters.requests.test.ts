// @vitest-environment node
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/shared/supabase/database.types";

vi.mock("server-only", () => ({}));
vi.mock("../data/clickup", () => ({ refreshClickUpTask: vi.fn(), syncQueuedIdeasToClickUp: vi.fn() }));
vi.mock("@/shared/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { supabaseCompetitorsDb } from "./competitors/supabase-competitors-db";
import { supabaseDiscoveryDb } from "./discovery/supabase-discovery-db";
import { deleteIdeaDrafts, supabaseDraftsDb, supabaseVoiceDb } from "./drafts/supabase-drafts-db";
import { supabaseBackfillDb, supabaseDigestDb, supabaseGateDb } from "./gate/supabase-gate-db";
import { supabaseRecreateDb } from "./recreate/supabase-recreate-db";
import { supabaseFocusDb } from "./review/supabase-focus-db";
import { supabaseReviewDb } from "./review/supabase-review-db";
import { supabaseSharpenDb } from "./sharpen/supabase-sharpen-db";
import { supabaseContextDb, supabaseFoundDb, supabaseFoundQueueDb, supabaseIngestDb, supabaseMetricsDb } from "./supabase-db";
import { supabaseTagsDb } from "./tags/supabase-tags-db";
import { supabaseTasteDb } from "./taste/supabase-taste-db";
import { supabaseTestsDb } from "./test-lab/supabase-tests-db";
import { supabaseTodayDb } from "./today/supabase-today-db";
import { topicsDb } from "./topics";

// The adapters have no logic worth a fake database, but every query must keep its owner filter, its
// conditional status and its columns. This pins the exact requests, result and error of every method.

const NOW = new Date("2026-12-01T18:00:00.000Z");
const AT = "2026-12-01T00:00:00.000Z";
const DAY = "2026-12-01";

/** One row wide enough for every table. */
const ROW = {
  id: "r1", user_id: "owner", idea_id: "i1", note_id: null, source_post_id: "r1", mode: "adjacent", status: "ready", options: [{ hook: "h" }], error: "", chips: ["a"], text: "t",
  created_at: AT, updated_at: AT, title: "T", hook: "H", hook_alt: null, belief_attacked: "b", value_to_listener: "v", why_it_stops: "w", outline: [{ beat: "one" }], pillar: "w2-advantage",
  format: "reel", obsidian_path: null, hook_type: "question", topic: "", score: 7, gate: { draft: { fails: 2 } }, gate_attempts: 1, day: DAY, slot: 1, kind: "cron", moment: "", variable: "hook_type",
  value: "question", recipe: {}, reason: "", post_id: "r1", judge_at: null, verdict: null, judge_metrics: {}, judged_at: AT, competitor_post_id: "r1", experiment_id: null, source_id: "r1",
  meta: { angle: "competitor-take" }, platform: "instagram", media_type: "reel", posted_at: "2026-11-30T12:00:00.000Z", tagged_at: AT, briefed_at: null, creator_id: "r1", username: "ann", views: 100, url: "https://x.y",
  caption: "c", external_id: "e1", thumbnail_url: "", tag_locks: ["topic"], tag_confidence: { topic: 1 }, onscreen_text: "", message: "", cta_type: "", post_style: "", cover_face: "", cover_text: "",
  cover_number: "", hook_spoken: "", hook_onscreen: "", hook_used: "used", is_test: false, captured_at: AT, metrics: { views: 5 }, rule: "R", evidence_count: 3, note_ids: ["r1"], proposal_id: null,
  source: "sharpen", origin: "manual", last_evidence_at: null, slug: "s1", label: "a", outcome: "suggested", sample: null, evidence: null, bio: "bio", decline_reason: "no", decided_at: AT, note: "n",
  week_start: "2026-11-23", started_at: AT, dimension: "topic", won: 1, lost: 0, flat: 0, total: 1, review_week: "2026-11-23", starts_on: "2026-11-24", ends_on: null, lifted_at: null, protected_until: null,
  inbox_since: null, test_id: "r1", value_a: "question", value_b: "stat", held: {}, opened_at: AT, closed_at: null, skip_reason: "s", conclusion: "", ingest_batch: "b1", profile_md: "md", exemplars: [],
  built_from: {}, built_at: AT, queue_rank: 1, requested_at: null, mined_at: null, feedback_reason: null, field: "title", pattern: "p", pushes_belief: null, format_note: null, followers: 5, usernames: ["ann"],
  suggested_at: AT, last_pulled_at: null, last_pull_status: null, shortcode: "sc", attempts: 0, looked_at: AT,
};

type Mode = "rows" | "empty" | "error" | "duplicate";

function recorder(mode: Mode) {
  const requests: string[] = [];
  const fetchFake: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? ` ${line(JSON.parse(init.body))}` : "";
    const extra = ["Prefer", "Accept"].map((h) => headers.get(h)).filter((h) => h && h !== "*/*" && h !== "application/json").join(" ");
    requests.push(`${init?.method} ${decodeURIComponent(url.pathname.replace("/rest/v1/", ""))}${searchOf(url)}${extra && ` [${extra}]`}${body}`);
    if (mode === "error" || mode === "duplicate") {
      return new Response(JSON.stringify({ message: "boom", code: mode === "duplicate" ? "23505" : "XX000" }), { status: 409, headers: { "content-type": "application/json" } });
    }
    // Like Postgres, only the selected columns come back.
    const wanted = url.searchParams.get("select")?.split(",") ?? [];
    const row = wanted.includes("*") ? ROW : Object.fromEntries(Object.entries(ROW).filter(([k]) => wanted.includes(k)));
    const rows = mode === "rows" ? [row] : [];
    const single = headers.get("Accept")?.includes("vnd.pgrst.object");
    if (single && rows.length === 0) return new Response(JSON.stringify({ code: "PGRST116", details: "The result contains 0 rows", message: "none" }), { status: 406 });
    return new Response(init?.method === "HEAD" ? null : JSON.stringify(single ? rows[0] : rows), { status: 200, headers: { "content-range": `0-0/${rows.length}`, "content-type": "application/json" } });
  };
  const client = createClient<Database>("http://db.test", "key", { global: { fetch: fetchFake }, auth: { persistSession: false } });
  return { client, requests };
}

const FOCUS = { skip: { hook_type: [], topic: [] }, doubleDown: { hook_type: [], topic: [] } };
const RESULT = { verdict: "pass", reader: "daniel", pillar: "w2-advantage", amplifica_pillar: null, failed: [], topic: "s1" };
const OUTCOME = { status: "passed", result: RESULT, rewritten: true, original: { hook: "old" }, fields: { title: "T2", hook: "H2", belief_attacked: "b", value_to_listener: "v", why_it_stops: "w", outline: ["one"] } };
const IDEA = { ...ROW, batch_date: DAY, quote: "q", quote_ref: "", source_id: "r1" };
/** What the engine's idea schema produces; `chain_key` is in it but is not a column. */
const NEW_IDEA = {
  format: "reel", title: "T", hook: "H", hook_alt: null, belief_attacked: "b", value_to_listener: "v", why_it_stops: "w", outline: [{ beat: "one" }], quote: "q", quote_ref: "", pillar: "w2-advantage",
  hook_type: "question", score: 7, batch_date: DAY, chain_key: "k",
};
const GATE = { result: RESULT, rewritten: false, checked_at: AT };
const CANDIDATE = { post: { ...ROW, caption: " cap " }, username: "ann", multiple: 3, thin: false };

/** Each adapter with the arguments of each method. A method missing from this list fails the test. */
const ADAPTERS: Record<string, { make: (c: never, u: string) => object; calls: Record<string, unknown[]> }> = {
  sharpen: {
    make: supabaseSharpenDb,
    calls: {
      idea: ["i1"], expireStale: ["i1", AT], countSince: [AT], live: ["i1"], insertNote: [{ ideaId: "i1", chips: ["a"], text: "t", source: "sharpen" }], insertPending: ["i1", null, ["a"], "t"], get: ["r1"],
      finish: ["r1", { status: "ready", options: [{ hook: "h" }] }], claim: ["r1", 1], unclaim: ["r1"], discard: ["r1"], patchIdea: ["i1", { hook: "h", outline: [{ beat: "x" }] }], topics: [], focus: [DAY], activeRules: [],
      liveForIdeas: [["i1"], NOW],
    },
  },
  recreate: {
    make: supabaseRecreateDb,
    calls: {
      expireStale: ["r1", AT], countSince: [AT], live: ["r1", "adjacent"], insertPending: ["r1", "adjacent"], get: ["r1"], finish: ["r1", { status: "failed", error: "x" }], claim: ["r1", 1], unclaim: ["r1"], linkIdea: ["r1", "i1"],
      topics: [], focus: [DAY], insertIdea: [{ ...NEW_IDEA, source_post_id: "r1", gate: GATE, topic: "s1" }], discard: ["r1"], sourceBasics: ["r1"], sourceContext: ["r1", NOW],
    },
  },
  today: {
    make: supabaseTodayDb,
    calls: {
      postSources: [["i1"]], topics: [], evidence: [NOW], liveTests: [], liveSlots: [DAY], focus: [DAY], unclaimedInboxIdeas: [2, FOCUS], idea: ["i1"], getExperiment: ["r1"], insertExperiment: [{ idea_id: "i1", day: DAY, slot: 1, recipe: { a: "b" }, judge_metrics: {} }],
      updateExperiment: ["r1", { status: "judged", judge_metrics: { reason: "x" } }], patchIdea: ["i1", { hook: "h", outline: [{ beat: "x" }] }], restoreIdea: ["i1", { hook: "h", outline: [], status: "inbox", score: 1 }], returnToInbox: ["i1"],
      insertMomentSource: ["m", DAY], insertMomentIdea: [{ ...NEW_IDEA, source_id: "r1" }, GATE], runFor: [DAY, "cron"], getRun: ["r1"], insertRun: [{ day: DAY, kind: "swap" }], updateRun: ["r1", { status: "ready" }], countRunsSince: [AT], openBefore: [DAY],
      postedToJudge: [], postMath: [["r1", "zz"], NOW], activeRules: [], discardSharpen: ["i1"], competitorCandidate: [DAY, NOW], markCompetitorBriefed: ["r1", AT], insertCompetitorSource: [CANDIDATE, "competitor-take"], page: [DAY, NOW],
    },
  },
  tests: {
    make: supabaseTestsDb,
    calls: {
      expireStale: [AT], live: [], countSince: [AT], insertProposing: ["button"], pickerInput: [NOW], writerContext: [{ ideaIds: ["r1"], held: { pillar: "w2-advantage" } }],
      openTest: ["r1", { held: {}, notes: [], dropped: [] }, [{ label: "a", value: "v", idea_id: "i1", hook: "h", card_text: "c", outline: ["x"], gate: GATE }]], failTest: ["r1", "bad", []], get: ["r1"], page: [NOW],
      withoutConclusion: [], setConclusion: ["r1", "c"], openTests: [], saveTyped: ["r1", "a", { views: 1, saves: 2, shares: 3, link: "l" }], median24h: [NOW], labels: [],
      judge: ["r1", { versions: [{ label: "a", views_24h: 1, saves_24h: 1, shares_24h: 1, read_at: AT, promote: true }], verdict: "a", verdict_line: "l", judged_at: AT }], pendingEffects: [], useIdea: ["i1", null], markEffects: ["r1", AT], close: ["r1", "skipped", "why"],
    },
  },
  discovery: {
    make: supabaseDiscoveryDb,
    calls: {
      creators: [], candidates: [["sampled"]], candidatesByUsername: [["ann"]], upsertCandidates: [[{ id: "x", username: "ann", outcome: "gathered" }], AT], setCandidate: ["r1", "sampled", { id: "x", username: "ann", sample: [], reason: "r" }, AT],
      runsForWeek: [DAY], pendingRuns: [], insertRun: [{ week_start: DAY, kind: "gather" }], updateRun: ["r1", { id: "x", week_start: DAY, status: "ready" }], suggest: ["ann", AT], lapse: ["r1", "ann", AT], decide: ["r1", "declined", "no", AT],
      declines: [5], logCall: ["cron", "n", AT], callsSince: ["button", AT], discoveryPage: [NOW],
    },
  },
  taste: {
    make: supabaseTasteDb,
    calls: {
      insertNote: [{ ideaId: null, chips: [], text: "t", source: "pass" }], unusedNotes: [], rules: [], proposalsSince: [AT], livePending: [AT], expireStaleProposals: [AT], insertProposal: ["auto"], finishProposal: ["r1", { status: "ready" }],
      applyProposal: ["r1", { inserts: [], evidence: [] }, ["n"], AT], setRule: ["r1", { status: "active" }], insertManualRule: ["R"], page: [NOW],
    },
  },
  tags: { make: supabaseTagsDb, calls: { topics: [], addTopic: [{ slug: "s", label: "L", pillar: "w2-advantage" }], untagged: [5, NOW], locksFor: [["r1"]], writeTags: ["r1", { topic: "s" }, AT] } },
  drafts: {
    make: supabaseDraftsDb,
    calls: {
      queuedWithoutDraft: [5, NOW], ideaById: ["r1"], setGate: ["r1", GATE], gateFail: ["r1", RESULT, 3, true], voice: [],
      storeDraft: [{ idea_id: "i1", raw: "r", humanized: "h", lint: [], model: "m", obsidian_path: "p", redo: false }],
    },
  },
  voice: { make: supabaseVoiceDb, calls: { voice: [], upsertVoice: [{ profile_md: "m", exemplars: [], files: [], previous_profile_md: null, built_at: AT }] } },
  deleteDrafts: { make: (c, u) => ({ run: () => deleteIdeaDrafts(c, u, "i1") }), calls: { run: [] } },
  competitors: {
    make: supabaseCompetitorsDb,
    calls: {
      creators: [], upsertCreator: ["ann"], removeCreator: ["r1"], setCreatorPull: [["r1"], AT, "ready"], latestRun: [], pendingRuns: [], insertRun: ["ap", AT, ["ann"]], updateRun: ["r1", { status: "ready" }],
      upsertPosts: [[{ username: "ann", shortcode: "sc" }], AT], postsForMedians: [AT], untaggedRecent: [AT], saveTags: ["r1", { topic: "x", tag_confidence: { a: 1 } }, AT], recentPosts: [AT], creatorsPage: [NOW],
    },
  },
  focus: {
    make: supabaseFocusDb,
    calls: { rows: [], insert: [[{ kind: "skip" }]], update: ["r1", { won: 2 }], remove: [["r1"]], restartInboxClock: [{ dimension: "topic", value: "x", at: AT, stillSkipped: FOCUS }] },
  },
  review: { make: supabaseReviewDb, calls: { posts: [NOW], followers: [DAY, DAY], gateIdeas: [NOW, NOW], topics: [], newestWeek: [], save: [{ week_start: DAY, narrative_md: "n", double_down: [], stop: [], review: {}, built_at: AT }] } },
  gate: { make: supabaseGateDb, calls: { topics: [], gatingIdeas: [5, ["i1"]], applyPass: ["r1", OUTCOME, IDEA], applyFail: ["r1", OUTCOME], bumpAttempt: [IDEA, "why"], giveUp: [IDEA, "why"] } },
  digest: { make: supabaseDigestDb, calls: { openBatches: [], markDigested: ["b1", AT] } },
  backfill: { make: supabaseBackfillDb, calls: { candidates: [5], applyPass: [IDEA, OUTCOME], applyFail: [IDEA, OUTCOME], markSkipped: ["r1"], refreshClickUp: ["r1"] } },
  topics: { make: topicsDb, calls: { list: [], add: [{ slug: "s", label: "L", pillar: "w2-advantage" }] } },
  ingest: { make: supabaseIngestDb, calls: { upsertSources: [[{ kind: "manual", external_id: "e1" }]], insertIdeas: [[{ title: "t" }]], markMined: [[{ kind: "manual", external_id: "e1", mined_at: AT }]] } },
  context: { make: supabaseContextDb, calls: { tasteRules: [], feedbackSince: [AT], queueDepth: [], ideaTitlesSince: [AT], postedTitles: [], sourceRules: [], sourceRuns: [], focus: [DAY], topics: [], voiceSummary: [], knownSources: [AT] } },
  metrics: {
    make: supabaseMetricsDb,
    calls: { upsertPosts: [[{ platform: "instagram", external_id: "e1" }]], updatePostMedia: [[{ id: "r1", media_type: "reel" }]], insertSnapshots: [[{ post_id: "r1", metrics: { views: 1 } }]], upsertComments: [[{ external_id: "e", meta: { a: 1 } }]] },
  },
  found: { make: supabaseFoundDb, calls: { getSource: [{ id: "r1" }], setMeta: ["r1", { a: 1 }] } },
  foundQueue: { make: supabaseFoundQueueDb, calls: { queuedFound: [] } },
};
/** Storage calls and nested adapters, not table requests. */
const NOT_RECORDED = new Set(["found.storeFile", "found.loadFile", "review.extra", "review.focus"]);

/** The order of filters and of the columns of an insert carries no meaning either. */
const searchOf = (url: URL): string => {
  const params = [...url.searchParams].map(([k, v]) => `${k}=${k === "columns" ? v.split(",").sort().join(",") : v}`);
  return params.length > 0 ? `?${params.sort().join("&")}` : "";
};
/** Key order carries no meaning, so it is sorted out of the record. */
const sorted = (_key: string, v: unknown): unknown =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v;
const line = (v: unknown): string => JSON.stringify(v instanceof Map ? { map: [...v].sort() } : v, sorted) ?? "nothing";

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000000");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(Object.entries(ADAPTERS))("%s", (name, { make, calls }) => {
  it("records every method", () => {
    const methods = Object.keys(make(recorder("rows").client as never, "owner")).filter((m) => !NOT_RECORDED.has(`${name}.${m}`));
    expect(Object.keys(calls).sort()).toEqual(methods.sort());
  });

  it.each(Object.entries(calls))("%s", async (method, args) => {
    const seen: string[] = [];
    for (const mode of ["rows", "empty", "error", "duplicate"] as const) {
      const { client, requests } = recorder(mode);
      const db = make(client as never, "owner") as Record<string, (...a: unknown[]) => Promise<unknown>>;
      const outcome = await db[method](...args).then((v) => `returns ${line(v)}`, (e: Error) => `throws ${e.message}`);
      await new Promise((done) => setTimeout(done)); // requests started in parallel with a failed one
      seen.push(`${mode}: ${outcome}`, ...requests.map((r) => `  ${r}`));
    }
    expect(seen.join("\n")).toMatchSnapshot();
  });
});
