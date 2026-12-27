// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// What the daily cron does: which steps run, in which order, with which limits, and what one failing step does
// to the reply. Every step is a stand-in that records its call.

const { calls, broken, record } = vi.hoisted(() => {
  const calls: string[] = [];
  const broken = new Set<string>();
  /** Records the call; plain values among its arguments are kept, clients and functions are not. */
  const record = (name: string) => async (...args: unknown[]) => {
    const plain = Object.assign({}, ...args.filter((a) => typeof a === "object" && a !== null && !(a instanceof Date))) as Record<string, unknown>;
    const facts = Object.entries(plain).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v) || v === null);
    const caller = plain.claude ?? (typeof plain.callerFor === "function" ? (plain.callerFor as (ms: number) => { claude: string })(1000).claude : undefined);
    const pulls = plain.pulls ? { pulls: Object.keys(plain.pulls) } : {};
    calls.push(`${name} ${JSON.stringify({ ...Object.fromEntries(facts), ...pulls, ...(caller ? { claude: caller } : {}) })}`);
    if (broken.has(name)) throw new Error(`${name} broke`);
    return name === "metrics" ? { ok: true, platforms: {} } : { done: name };
  };
  return { calls, broken, record };
});

vi.mock("@/shared/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/features/content/data/claude", () => ({ anthropicToolCaller: (o: { timeoutMs: number; maxRetries: number }) => ({ claude: `${o.timeoutMs}ms, ${o.maxRetries} retries` }) }));
vi.mock("@/features/content/data/metrics/metrics", () => ({ runMetricsCron: record("metrics") }));
vi.mock("@/features/content/data/metrics/account-stats", () => ({ storeFollowers: record("followers"), supabaseAccountStatsDb: () => ({}), loadFollowerCount: vi.fn() }));
vi.mock("@/features/content/data/test-lab/test-lab-cron", () => ({ runTestsCron: record("tests") }));
vi.mock("@/features/content/data/test-lab/test-lab", () => ({ writeConclusions: record("conclusions") }));
vi.mock("@/features/content/data/competitors/competitor-cron", () => ({ runCompetitorCron: record("competitors") }));
vi.mock("@/features/content/data/discovery/discovery-cron", () => ({ runDiscoveryCron: record("discovery") }));
vi.mock("@/features/content/data/review/focus", () => ({ addTestDoubleDown: vi.fn(), releaseEndedSkips: record("released") }));
vi.mock("@/features/content/data/today/today-cron", () => ({ runTodayCron: record("today") }));
vi.mock("@/features/content/data/gate/gate-sweep", () => ({ runGateSweep: record("gate") }));
vi.mock("@/features/content/data/gate/gate-digest", () => ({ postDigests: record("digests"), clickUpChatPoster: () => vi.fn() }));
vi.mock("@/features/content/data/gate/gate-backfill", () => ({ runBackfill: record("backfill") }));
vi.mock("@/features/content/data/tags/topic-backfill", () => ({ runTopicBackfill: record("topics"), supabaseTopicBackfillDb: () => ({}) }));
for (const [path, name] of [
  ["supabase-db", "supabaseMetricsDb"],
  ["discovery/supabase-discovery-db", "supabaseDiscoveryDb"],
  ["test-lab/supabase-tests-db", "supabaseTestsDb"],
  ["competitors/supabase-competitors-db", "supabaseCompetitorsDb"],
  ["today/supabase-today-db", "supabaseTodayDb"],
  ["review/supabase-focus-db", "supabaseFocusDb"],
]) vi.doMock(`@/features/content/data/${path}`, () => ({ [name]: () => ({}) }));
vi.doMock("@/features/content/data/gate/supabase-gate-db", () => ({ supabaseGateDb: () => ({}), supabaseDigestDb: () => ({}), supabaseBackfillDb: () => ({}) }));

const get = async (query = "", secret = "s3cret") => {
  const { GET } = await import("./route");
  const res = await GET(new Request(`https://x.test/api/content/cron/metrics${query}`, { headers: { authorization: `Bearer ${secret}` } }));
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, calls: [...calls] };
};
const names = (list: string[]) => list.map((c) => c.split(" ")[0]);

beforeEach(() => {
  calls.length = 0;
  broken.clear();
  vi.stubEnv("CRON_SECRET", "s3cret");
  vi.stubEnv("CONTENT_OWNER_USER_ID", "owner");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the daily content cron", () => {
  it("runs every step in order, with its Claude limits", async () => {
    expect(await get()).toMatchSnapshot();
  });

  it("refuses a wrong secret and an unknown platform", async () => {
    expect((await get("", "wrong")).status).toBe(401);
    expect(await get("?platform=tiktok")).toEqual({ status: 400, body: { error: "unknown platform tiktok" }, calls: [] });
  });

  it("narrows to one platform, still making Today's briefs", async () => {
    expect(names((await get("?platform=instagram")).calls)).toEqual(["metrics", "followers", "today"]);
    calls.length = 0;
    expect(names((await get("?platform=youtube")).calls)).toEqual(["metrics", "today"]);
  });

  it("competitors=now adds the competitor and creator steps to a one-platform run, forced", async () => {
    const r = await get("?platform=youtube&competitors=now&creators=now");
    expect(names(r.calls)).toEqual(["metrics", "competitors", "discovery", "today"]);
    expect(r).toMatchSnapshot();
  });

  it.each(["tests", "competitors", "discovery", "released", "today", "gate", "digests", "conclusions"])("a failing %s step is reported and the rest still run", async (name) => {
    broken.add(name);
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.body[name]).toEqual({ error: `${name} broke` });
    expect(names(r.calls)).toHaveLength(10);
    expect(vi.mocked(console.error).mock.calls.map((c) => String(c[0]))).toMatchSnapshot();
  });

  it("failed pulls are a 500 and nothing after them runs", async () => {
    broken.add("metrics");
    const r = await get();
    expect(r).toMatchObject({ status: 500, body: { error: "metrics broke" } });
    expect(names(r.calls)).toEqual(["metrics"]);
  });

  it("leaves the conclusions for tomorrow with less than 45 seconds left", async () => {
    const start = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(start + 240_000);
    const r = await get();
    expect(names(r.calls)).not.toContain("conclusions");
    expect(r.body.conclusions).toBe(0);
  });

  it.each(["backfill=dry", "backfill=run", "topics=dry", "topics=run", "topics=run&after=2026-12-01"])("%s runs only that pass, dry unless asked to run", async (query) => {
    expect(await get(`?${query}`)).toMatchSnapshot();
  });

  it("a failed pass is a 500, and a bad cursor a 400", async () => {
    broken.add("backfill").add("topics");
    expect(await get("?backfill=run")).toMatchObject({ status: 500, body: { backfill: "run", error: "backfill broke" } });
    expect(await get("?topics=dry")).toMatchObject({ status: 500, body: { topics: "dry", error: "topics broke" } });
    expect(await get("?topics=dry&after=soon")).toMatchObject({ status: 400, body: { error: "after must be a timestamp" } });
  });
});
