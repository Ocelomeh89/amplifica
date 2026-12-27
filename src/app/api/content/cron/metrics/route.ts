import { NextResponse } from "next/server";
import { createAdminClient } from "@/shared/supabase/admin";
import { authorizeRoutine } from "@/features/content/data/api-auth";
import { runMetricsCron, type CronPlatform } from "@/features/content/data/metrics/metrics";
import { supabaseMetricsDb } from "@/features/content/data/supabase-db";
import { runCompetitorCron } from "@/features/content/data/competitors/competitor-cron";
import { runDiscoveryCron } from "@/features/content/data/discovery/discovery-cron";
import { supabaseDiscoveryDb } from "@/features/content/data/discovery/supabase-discovery-db";
import { runTestsCron } from "@/features/content/data/test-lab/test-lab-cron";
import { writeConclusions } from "@/features/content/data/test-lab/test-lab";
import { supabaseTestsDb } from "@/features/content/data/test-lab/supabase-tests-db";
import { addTestDoubleDown, releaseEndedSkips } from "@/features/content/data/review/focus";
import { runGateSweep } from "@/features/content/data/gate/gate-sweep";
import { supabaseBackfillDb, supabaseDigestDb, supabaseGateDb } from "@/features/content/data/gate/supabase-gate-db";
import { runBackfill } from "@/features/content/data/gate/gate-backfill";
import { runTopicBackfill, supabaseTopicBackfillDb } from "@/features/content/data/tags/topic-backfill";
import { clickUpChatPoster, postDigests } from "@/features/content/data/gate/gate-digest";
import { supabaseCompetitorsDb } from "@/features/content/data/competitors/supabase-competitors-db";
import { apifyClientFromEnv } from "@/features/content/data/pulls/apify";
import { anthropicToolCaller } from "@/features/content/data/claude";
import { supabaseTodayDb } from "@/features/content/data/today/supabase-today-db";
import { loadFollowerCount, storeFollowers, supabaseAccountStatsDb } from "@/features/content/data/metrics/account-stats";
import { runTodayCron } from "@/features/content/data/today/today-cron";
import { supabaseFocusDb } from "@/features/content/data/review/supabase-focus-db";
import { chicagoIsoDate } from "@/features/content/engine/best-times";
import { pullBeehiiv } from "@/features/content/data/pulls/beehiiv";
import { pullIgFollowers, pullInstagram } from "@/features/content/data/pulls/instagram";
import { CHANNEL_HANDLE, pullYouTube } from "@/features/content/data/pulls/youtube";
import { messageOf } from "@/shared/guards";

export const dynamic = "force-dynamic";
// Next 14 still caches GET fetches here (the Supabase reads) without this; see wiring.test.ts.
export const fetchCache = "force-no-store";
export const maxDuration = 300;

const PLATFORMS: CronPlatform[] = ["instagram", "youtube", "beehiiv"];

const BUDGET_SECONDS = 280;
const CONCLUSIONS_NEED_SECONDS = 45;
const GATE_SWEEP_LIMIT = 20;
const BACKFILL_LIMIT = 25;
const TOPIC_BACKFILL_LIMIT = 100;

const quickCaller = (timeoutMs: number) => anthropicToolCaller({ timeoutMs, maxRetries: 0 });

const instagramEnv = () => ({ apiKey: process.env.COMPOSIO_API_KEY, connectionId: process.env.COMPOSIO_IG_CONNECTION_ID, userId: process.env.COMPOSIO_USER_ID });

const PULLS = {
  instagram: () => pullInstagram(instagramEnv()),
  youtube: () => pullYouTube({ apiKey: process.env.YOUTUBE_API_KEY, channelId: process.env.YOUTUBE_CHANNEL_ID, handle: CHANNEL_HANDLE }),
  beehiiv: () => pullBeehiiv({ apiKey: process.env.BEEHIIV_API_KEY, publicationId: process.env.BEEHIIV_PUBLICATION_ID }),
};

/** Runs one part of the cron. A failure is logged and reported in the reply; it never fails the metrics run. */
async function step<T>(name: string, work: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await work();
  } catch (e) {
    console.error(`content ${name} failed`, e);
    return { error: messageOf(e) };
  }
}

type Run = { owner: string; timeLeft: () => number };

/** A one-time pass asked for by hand: `dry` reports what it would do and writes nothing, `run` writes. Nothing else runs. */
async function backfillReply(key: string, mode: string, name: string, work: () => Promise<object>) {
  const report = await step(name, work);
  return NextResponse.json({ [key]: mode, ...report }, { status: "error" in report ? 500 : 200 });
}

/** `?backfill=`: the brand gate over ideas from before it existed, 25 ideas a call. */
const gateBackfill = (mode: string, { owner, timeLeft }: Run) =>
  backfillReply("backfill", mode, "gate backfill", () =>
    runBackfill(supabaseBackfillDb(createAdminClient(), owner), quickCaller(60_000), { dryRun: mode !== "run", limit: BACKFILL_LIMIT, timeLeft })
  );

/** `?topics=`: a topic for each idea without one, 100 ideas a call, from `?after=` on. */
function topicBackfill(mode: string, after: string | null, { owner, timeLeft }: Run) {
  if (after !== null && Number.isNaN(Date.parse(after))) return NextResponse.json({ error: "after must be a timestamp" }, { status: 400 });
  return backfillReply("topics", mode, "topic backfill", () =>
    runTopicBackfill(supabaseTopicBackfillDb(createAdminClient(), owner), quickCaller(60_000), { dryRun: mode !== "run", limit: TOPIC_BACKFILL_LIMIT, after, timeLeft })
  );
}

/** Everything after the pulls. The order matters: each step uses what the ones before it stored, and the last ones run on the time that is left. */
async function followUps(params: URLSearchParams, startedAt: Date, { owner, timeLeft }: Run) {
  const only = params.get("platform");
  const force = params.get("competitors") === "now";
  const everything = !only;
  const admin = createAdminClient();
  const testsDb = supabaseTestsDb(admin, owner);

  // One follower reading a day, for the weekly review's follows tile.
  const followers =
    everything || only === "instagram"
      ? await step("follower count", () => storeFollowers(supabaseAccountStatsDb(admin, owner), () => pullIgFollowers(instagramEnv()), new Date()))
      : null;
  // Judge any open Trial Reel test whose numbers are in, close one nobody posted, retry missed follow-ups. No Claude call.
  const tests = everything ? await step("tests cron", () => runTestsCron({ db: testsDb, deps: { addTestDoubleDown }, userId: owner, now: new Date() })) : null;
  // Competitor posts are collected and tagged before Today so a fresh one can take slot 2.
  const competitors =
    everything || force
      ? await step("competitor cron", () =>
          runCompetitorCron({ db: supabaseCompetitorsDb(admin, owner), apifyFor: () => apifyClientFromEnv(process.env), callerFor: quickCaller, now: new Date(), force, timeLeft })
        )
      : null;
  // Collect finished creator discovery runs and start the next one. No Claude call: judging runs behind the weekly routine's endpoint.
  const discovery =
    everything || force
      ? await step("discovery cron", () =>
          runDiscoveryCron({
            db: supabaseDiscoveryDb(admin, owner),
            apifyFor: () => apifyClientFromEnv(process.env),
            own: () => loadFollowerCount(owner),
            now: new Date(),
            force: params.get("creators") === "now",
            timeLeft,
          })
        )
      : null;
  // Skips that ended give their hidden ideas a fresh Inbox clock before Today picks ideas.
  const released = everything ? await step("skip release", () => releaseEndedSkips(supabaseFocusDb(admin, owner), chicagoIsoDate(new Date()))) : null;
  // Today's briefs come after the pulls so judging sees fresh snapshots. When this fails the page offers Make now.
  const today = await step("today cron", () => runTodayCron({ db: supabaseTodayDb(admin, owner), callerFor: quickCaller, startedAt, now: new Date() }));
  // The brand gate releases any idea still waiting (a background sweep that died, or an API outage).
  // The background sweep after ingest does most of the work.
  const gate = everything ? await step("gate sweep", () => runGateSweep(supabaseGateDb(admin, owner), quickCaller(30_000), { limit: GATE_SWEEP_LIMIT, timeLeft })) : null;
  // The ClickUp digest lists a routine batch's ideas once the gate has settled all of them.
  const digests = everything
    ? await step("gate digest", () =>
        postDigests(
          supabaseDigestDb(admin, owner),
          clickUpChatPoster({ token: process.env.CLICKUP_API_TOKEN, workspaceId: process.env.CLICKUP_WORKSPACE_ID }),
          new Date(),
          process.env.NEXT_PUBLIC_SITE_URL ?? "https://amplificawealth.com"
        )
      )
    : 0;
  // The two-sentence conclusion on a judged test. A miss is tried again tomorrow.
  const conclusions =
    everything && timeLeft() >= CONCLUSIONS_NEED_SECONDS ? await step("test conclusions", () => writeConclusions(testsDb, quickCaller(30_000), timeLeft)) : 0;

  return { followers, released, tests, conclusions, gate, digests, competitors, discovery, today };
}

// Vercel Cron calls this daily with `Authorization: Bearer <CRON_SECRET>`.
// `?platform=` narrows to one pull for a manual check. `?competitors=now` starts the
// weekly competitor pull on any day (and runs the competitor step with `?platform=`).
export async function GET(req: Request) {
  const startedAt = new Date();
  const auth = authorizeRoutine(req, process.env.CRON_SECRET);
  if ("response" in auth) return auth.response;
  const { owner } = auth;
  const run: Run = { owner, timeLeft: () => BUDGET_SECONDS - (Date.now() - startedAt.getTime()) / 1000 };
  const params = new URL(req.url).searchParams;

  const backfill = params.get("backfill");
  if (backfill === "dry" || backfill === "run") return gateBackfill(backfill, run);
  const topics = params.get("topics");
  if (topics === "dry" || topics === "run") return topicBackfill(topics, params.get("after"), run);

  const only = params.get("platform");
  const wanted = PLATFORMS.filter((p) => !only || p === only);
  if (wanted.length === 0) return NextResponse.json({ error: `unknown platform ${only}` }, { status: 400 });

  const reply = await step("metrics cron", async () => {
    const pulls: Partial<typeof PULLS> = Object.fromEntries(wanted.map((p) => [p, PULLS[p]]));
    const report = await runMetricsCron({ db: supabaseMetricsDb(createAdminClient(), owner), userId: owner, now: new Date(), pulls });
    return { ...report, ...(await followUps(params, startedAt, run)) };
  });
  return NextResponse.json(reply, { status: "ok" in reply && reply.ok ? 200 : 500 });
}
