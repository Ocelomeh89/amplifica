import { WINDOW_DAYS, scorePosts } from "@/features/content/engine/baseline";
import { chicagoIsoDate } from "@/features/content/engine/best-times";
import { controlRecipe, evidenceCounts, outcomeOf } from "@/features/content/engine/experiments";
import { evidenceWithoutSkipped, focusCounts, isSkipped, type ExtraOutcome } from "@/features/content/engine/focus";
import { RECENT_HOOK_DAYS } from "@/features/content/engine/recreate";
import type { PastTest, PickerInput } from "@/features/content/engine/test-lab-picker";
import { PROPOSALS_PER_DAY, STALE_PROPOSING_MINUTES, median24h, outcomesOf } from "@/features/content/engine/test-lab-verdict";
import { fromJson, queries, toJson, type Client } from "../db";
import { DAY, MINUTE } from "../job";
import { loadPostsForMath } from "../metrics/performance";
import { chicagoDayStart } from "../recreate/recreate";
import { activeFocus, type FocusRow } from "../review/focus";
import { supabaseFocusDb } from "../review/supabase-focus-db";
import { hookOf, loadHeldIdeaIds } from "../shared-reads";
import { loadTopics } from "../topics";
import type { TestRow, TestView, TestsDb } from "./test-lab";

const PAST_DAYS = 120;
const PAST_SHOWN = 50;
const SKIP_REASONS_KEPT = 5;
const HOOKS_EACH = 40;

const q = queries("tests");
const present = (list: string[]) => list.filter(Boolean);

/**
 * What the judged tests add to the evidence counts: a win and a loss, or a flat for each value. Shared with the
 * review's `loadExtraOutcomes`. Every query filters by the owner.
 */
export async function loadJudgedOutcomes(client: Client, userId: string, windowStart: Date): Promise<ExtraOutcome[]> {
  const rows = await q.rows(
    "outcomes",
    client.from("content_tests").select("variable, value_a, value_b, verdict, judged_at").eq("user_id", userId).eq("status", "judged").gte("judged_at", windowStart.toISOString())
  );
  return rows.flatMap(({ variable, value_a, value_b, verdict, judged_at }) =>
    variable && value_a && value_b && verdict && judged_at ? outcomesOf({ variable, value_a, value_b, verdict, judged_at }) : []
  );
}

/** The last 120 days of tests that reached a question, for the picker's no-repeat and rule 1. */
async function loadPast(client: Client, userId: string, now: Date): Promise<PastTest[]> {
  const since = new Date(now.getTime() - PAST_DAYS * DAY).toISOString();
  const rows = await q.rows(
    "past",
    client.from("content_tests").select("variable, value_a, value_b, status, verdict, held, opened_at, judged_at").eq("user_id", userId).gte("created_at", since)
  );
  return rows.flatMap(({ variable, value_a, value_b, held, ...t }) =>
    variable && value_a && value_b ? [{ ...t, variable, a: value_a, b: value_b, held: fromJson<PastTest["held"]>(held) }] : []
  );
}

/** Hook type to the topics it has won on, from winning Reels and from judged hook tests. */
function hookWins(winners: { hook_type: string; topic: string }[], past: PastTest[]): Record<string, string[]> {
  const tested = past.flatMap((t) =>
    t.variable === "hook_type" && t.status === "judged" && (t.verdict === "a" || t.verdict === "b") ? [{ hook_type: t[t.verdict], topic: t.held.topic ?? "" }] : []
  );
  const topics = new Map<string, Set<string>>();
  for (const { hook_type, topic } of [...winners, ...tested]) {
    if (hook_type === "" || topic === "") continue;
    topics.set(hook_type, (topics.get(hook_type) ?? new Set()).add(topic));
  }
  return Object.fromEntries([...topics].map(([hook, list]) => [hook, [...list]]));
}

const endedSkips = (rows: FocusRow[], today: string) =>
  rows
    .filter((r) => r.kind === "skip" && (r.lifted_at !== null || (r.ends_on !== null && r.ends_on <= today)))
    .map((r) => ({ dimension: r.dimension, value: r.value, ended_on: (r.lifted_at ?? r.ends_on ?? today).slice(0, 10) }));

/** A proposing row older than 10 minutes is a dead job: read it as failed, as Today does, so the button comes back. */
const asOf = (now: Date) => {
  const staleBefore = new Date(now.getTime() - STALE_PROPOSING_MINUTES * MINUTE).toISOString();
  return (t: TestRow): TestRow => (t.status === "proposing" && t.created_at < staleBefore ? { ...t, status: "failed", error: "Timed out" } : t);
};

const isFinished = (t: TestRow) => t.status === "judged" || t.status === "skipped" || t.status === "not_run";
const finishedAt = (t: TestRow) => t.judged_at ?? t.closed_at ?? t.created_at;

/**
 * Every query filters by the owner. The cron and the background jobs run with the admin client, which
 * bypasses RLS, so this filter is what keeps them to Miguel's rows.
 */
export function supabaseTestsDb(client: Client, userId: string): TestsDb {
  const tests = () => client.from("content_tests");
  const versions = () => client.from("content_test_versions");
  const ideas = () => client.from("content_ideas");

  /** Tests with their versions, in one extra read. */
  const withVersions = async (rows: TestRow[]): Promise<TestView[]> => {
    if (rows.length === 0) return [];
    const all = await q.rows("versions", versions().select("*").eq("user_id", userId).in("test_id", rows.map((r) => r.id)).order("label"));
    return rows.map((r) => ({ ...r, versions: all.filter((v) => v.test_id === r.id) }));
  };

  const labels = async () => Object.fromEntries((await loadTopics(client, userId)).map((t) => [t.slug, t.label]));

  /** The Inbox Reels a test could carry, best first: not briefed by Today, not held by a live test, not under a skip. */
  const freeIdeas = async (focus: PickerInput["focus"]): Promise<PickerInput["ideas"]> => {
    const [held, briefed, rows] = await Promise.all([
      loadHeldIdeaIds(client, userId, "tests"),
      q.rows("briefed", client.from("content_experiments").select("idea_id").eq("user_id", userId)),
      q.rows(
        "ideas",
        ideas()
          .select("id, pillar, hook_type, topic")
          .eq("user_id", userId)
          .eq("status", "inbox")
          .eq("format", "reel")
          .neq("topic", "")
          .order("score", { ascending: false })
          .order("created_at", { ascending: false })
          .limit(100)
      ),
    ]);
    const taken = new Set([...briefed.map((b) => b.idea_id), ...held]);
    return rows.filter((i) => !taken.has(i.id) && i.pillar !== "" && !isSkipped(focus, i)).map(({ id, topic, pillar }) => ({ id, topic, pillar }));
  };

  return {
    labels,

    expireStale: (beforeIso) =>
      q.run(
        "expire",
        tests().update({ status: "failed", error: "Timed out", closed_at: new Date().toISOString() }).eq("user_id", userId).eq("status", "proposing").lt("created_at", beforeIso)
      ),

    live: () => q.first("live", tests().select("*").eq("user_id", userId).in("status", ["proposing", "open"]).limit(1)),
    countSince: (sinceIso) => q.count("count", tests().select("id", { count: "exact", head: true }).eq("user_id", userId).gte("created_at", sinceIso)),
    // The one-live index lets only one proposing or open row in; a second start loses quietly.
    insertProposing: (trigger) => q.insertUnlessTaken("insert", tests().insert({ user_id: userId, trigger }).select("id")),

    async pickerInput(now) {
      const today = chicagoIsoDate(now);
      const windowStart = new Date(now.getTime() - WINDOW_DAYS * DAY);
      const focusRows = await supabaseFocusDb(client, userId).rows();
      const focus = activeFocus(focusRows, today);
      const [posts, extra, topics] = await Promise.all([loadPostsForMath(client, userId), loadJudgedOutcomes(client, userId, windowStart), loadTopics(client, userId)]);
      const scores = new Map(scorePosts(posts, now).scores.map((s) => [s.id, s]));
      const ev = evidenceCounts(posts, scores, windowStart, extra);
      const counts = focusCounts(posts, scores, windowStart, extra);
      const control = controlRecipe(evidenceWithoutSkipped(ev, focus));
      const winners = posts.filter(
        (p) => p.media_type === "reel" && p.tagged_at !== null && new Date(p.posted_at) >= windowStart && outcomeOf(scores.get(p.id)?.status ?? null) === "won"
      );
      const past = await loadPast(client, userId, now);
      return {
        counts: { hook_type: counts.hook_type, topic: counts.topic, onscreen_text: ev.onscreen_text },
        control: { hook_type: control.hook_type, onscreen_text: control.onscreen_text },
        focus,
        hookWinTopics: hookWins(winners, past),
        endedSkips: endedSkips(focusRows, today),
        topics,
        ideas: await freeIdeas(focus),
        past,
        today,
      };
    },

    async writerContext(question) {
      const [topics, carried, skipped, rules] = await Promise.all([
        loadTopics(client, userId),
        q.rows("writer ideas", ideas().select("id, title, hook, topic").eq("user_id", userId).in("id", question.ideaIds)),
        q.rows(
          "writer skips",
          tests().select("skip_reason").eq("user_id", userId).eq("status", "skipped").neq("skip_reason", "").order("closed_at", { ascending: false }).limit(SKIP_REASONS_KEPT)
        ),
        q.rows("writer rules", client.from("content_taste_rules").select("rule").eq("user_id", userId).eq("status", "active").order("evidence_count", { ascending: false })),
      ]);
      const since = new Date(Date.now() - RECENT_HOOK_DAYS * DAY).toISOString();
      const [ideaHooks, postHooks] = await Promise.all([
        q.rows(
          "writer hooks",
          ideas().select("hook").eq("user_id", userId).in("status", ["inbox", "queued"]).gte("created_at", since).order("created_at", { ascending: false }).limit(HOOKS_EACH)
        ),
        // A test post's hook is a recent hook too, so this read keeps test posts.
        q.rows(
          "writer post hooks",
          client.from("content_posts").select("hook_spoken, hook_onscreen, hook_used").eq("user_id", userId).gte("posted_at", since).order("posted_at", { ascending: false }).limit(HOOKS_EACH)
        ),
      ]);
      const byId = new Map(carried.map(({ id, ...idea }) => [id, idea]));
      return {
        ideas: question.ideaIds.map((id) => byId.get(id) ?? { title: "", hook: "", topic: "" }),
        skipReasons: present(skipped.map((t) => t.skip_reason)),
        recentHooks: [...new Set(present([...ideaHooks.map((i) => i.hook), ...postHooks.map(hookOf)]))],
        rules: rules.map((r) => r.rule),
        pillarTopics: topics.filter((t) => t.pillar === question.held.pillar).map((t) => t.slug),
      };
    },

    async openTest(id, { held, notes, dropped, ...patch }, rows) {
      // Versions first: they need the proposing row to exist, and a row left proposing without versions goes stale and fails.
      await q.run(
        "versions insert",
        versions().insert(rows.map(({ outline, gate, ...v }) => ({ user_id: userId, test_id: id, ...v, outline: toJson(outline), gate: toJson(gate) })))
      );
      const opened = await q.changed(
        "open",
        tests()
          .update({ ...patch, held: toJson(held), notes: toJson(notes), dropped: toJson(dropped), status: "open" })
          .eq("id", id)
          .eq("user_id", userId)
          .eq("status", "proposing")
          .select("id")
      );
      // The row was failed or expired meanwhile: take the versions back.
      if (!opened) await versions().delete().eq("test_id", id).eq("user_id", userId);
      return opened;
    },

    failTest: (id, error, dropped) =>
      q.run(
        "fail",
        tests()
          .update({ status: "failed", error, dropped: toJson(dropped), closed_at: new Date().toISOString() })
          .eq("id", id)
          .eq("user_id", userId)
          .eq("status", "proposing")
      ),

    async get(id) {
      const row = await q.first("get", tests().select("*").eq("user_id", userId).eq("id", id).limit(1));
      return row && { ...row, versions: await q.rows("get versions", versions().select("*").eq("user_id", userId).eq("test_id", id).order("label")) };
    },

    async page(now) {
      const rows = (await q.rows("page", tests().select("*").eq("user_id", userId).order("created_at", { ascending: false }).limit(60))).map(asOf(now));
      const dayStart = chicagoDayStart(now).toISOString();
      const finished = rows.filter(isFinished).sort((a, b) => finishedAt(b).localeCompare(finishedAt(a)));
      const open = rows.find((t) => t.status === "open");
      const latest = finished.find((t) => t.status === "judged");
      const past = finished.filter((t) => t !== latest).slice(0, PAST_SHOWN);
      const views = await withVersions([open, latest, ...past].filter((t) => t !== undefined));
      const view = (t: TestRow | undefined) => views.find((v) => v.id === t?.id) ?? null;
      const newest = rows[0];
      return {
        open: view(open),
        proposing: rows.some((t) => t.status === "proposing"),
        lastFailed: newest?.status === "failed" && newest.created_at >= dayStart ? { error: newest.error } : null,
        latest: view(latest),
        past: past.flatMap((t) => view(t) ?? []),
        proposalsLeft: Math.max(0, PROPOSALS_PER_DAY - rows.filter((t) => t.created_at >= dayStart).length),
        labels: await labels(),
      };
    },

    withoutConclusion: async () =>
      withVersions(await q.rows("without conclusion", tests().select("*").eq("user_id", userId).eq("status", "judged").eq("conclusion", "").order("judged_at"))),
    setConclusion: (id, text) => q.run("conclusion", tests().update({ conclusion: text }).eq("id", id).eq("user_id", userId).eq("conclusion", "")),
    openTests: async () => withVersions(await q.rows("open", tests().select("*").eq("user_id", userId).eq("status", "open").order("created_at"))),

    async saveTyped(testId, label, n) {
      const open = await q.first("typed check", tests().select("id").eq("user_id", userId).eq("id", testId).eq("status", "open").limit(1));
      if (!open) return false;
      return q.changed(
        "typed save",
        versions()
          .update({ typed_views: n.views, typed_saves: n.saves, typed_shares: n.shares, link: n.link })
          .eq("user_id", userId)
          .eq("test_id", testId)
          .eq("label", label)
          .select("id")
      );
    },

    async median24h(now) {
      // Normal Reels only: the default read leaves test posts out.
      const since = now.getTime() - WINDOW_DAYS * DAY;
      const posts = await loadPostsForMath(client, userId);
      return median24h(posts.filter((p) => p.platform === "instagram" && p.media_type === "reel" && new Date(p.posted_at).getTime() >= since));
    },

    async judge(id, { versions: readings, ...verdict }) {
      for (const { label, ...reading } of readings) {
        await q.run("judge version", versions().update(reading).eq("user_id", userId).eq("test_id", id).eq("label", label));
      }
      return q.changed("judge", tests().update({ status: "judged", ...verdict }).eq("id", id).eq("user_id", userId).eq("status", "open").select("id"));
    },

    pendingEffects: async () =>
      withVersions(await q.rows("pending effects", tests().select("*").eq("user_id", userId).eq("status", "judged").is("effects_at", null).order("judged_at"))),

    async useIdea(ideaId, postId) {
      // Outcome C has no post row: the idea is used up by archiving it, and only while it is still in the Inbox or queue
      // (an idea Miguel passed meanwhile is left as it is). Linking a post is the post-picker variant, not built.
      if (postId !== null) throw new Error("Linking an idea to a test post is not built yet.");
      await q.run("use idea", ideas().update({ status: "archived" }).eq("id", ideaId).eq("user_id", userId).in("status", ["inbox", "queued"]));
    },

    markEffects: (id, atIso) => q.run("effects", tests().update({ effects_at: atIso }).eq("id", id).eq("user_id", userId)),

    close: (id, status, reason) =>
      q.changed(
        "close",
        tests()
          .update({ status, closed_at: new Date().toISOString(), ...(status === "skipped" ? { skip_reason: reason } : { error: reason }) })
          .eq("id", id)
          .eq("user_id", userId)
          .eq("status", "open")
          .select("id")
      ),
  };
}
