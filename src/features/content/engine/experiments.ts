import { statusOf, type Multiplier, type PostScore, type Status } from "./baseline";
import type { NormalizedPost } from "./normalize";
import { CTA_TYPES, HOOK_TYPES, LOW_CONFIDENCE, MESSAGES, ONSCREEN_TEXT, POST_STYLES, TAG_LABELS, type PostTags } from "./tags";
import { isEligible, type WinnerPost } from "./winners";
import type { ExtraOutcome } from "./focus";
import { isOneOf, mapKeys } from "@/shared/guards";

// Today: daily briefs as one-variable tests. Pure logic for the evidence counts,
// control recipe, picker, reason and verdict lives here; nothing in this file
// touches the database.

/** Every choice a brief can test: the six tags (cover is one), topic, and source (slice 6: competitor or own). */
export const VARIABLES = ["hook_type", "onscreen_text", "cta_type", "post_style", "cover", "message", "topic", "source"] as const;
/** The form choices a brief holds still at the control recipe. Message and topic come from the idea. */
export const HELD_STILL = ["hook_type", "onscreen_text", "cta_type", "post_style", "cover"] as const;
export const EXPERIMENT_KINDS = ["proposed", "moment", "competitor"] as const;
export const EXPERIMENT_STATUSES = ["open", "posted", "judged", "unjudged", "skipped", "discarded"] as const;
export const VERDICTS = ["won", "lost", "flat"] as const;
export const RUN_KINDS = ["cron", "swap", "moment", "makenow"] as const;
export const RUN_STATUSES = ["pending", "ready", "failed"] as const;

export type Variable = (typeof VARIABLES)[number];
export type HeldStill = (typeof HELD_STILL)[number];
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number];
export type Verdict = (typeof VERDICTS)[number];
export type RunKind = (typeof RUN_KINDS)[number];

/** A value with fewer eligible posts than this is thin evidence: worth testing, not yet a rule. */
export const EXPLORE_BELOW = 5;
/** The tally marks a value with fewer eligible posts than this as thin. */
export const TALLY_THIN_BELOW = 3;

export type Outcome = "won" | "lost" | "flat";
/** Promising and Viral are wins, Lagging a loss, Normal flat; Pending and no status do not count. */
export function outcomeOf(status: Status | null): Outcome | null {
  if (status === "Promising" || status === "Viral") return "won";
  if (status === "Lagging") return "lost";
  if (status === "Normal") return "flat";
  return null;
}

const coverKey = (face: boolean, text: boolean, number: boolean): string =>
  [face && "face", text && "text", number && "number"].filter((part) => part !== false).join("+") || "none";

const YES_NO = [true, false];
const SOME_COVER = YES_NO.flatMap((face) => YES_NO.flatMap((text) => YES_NO.map((number) => coverKey(face, text, number)))).filter((v) => v !== "none");
/** The eight cover combinations, face first, none last. */
export const COVER_VALUES: readonly string[] = [...SOME_COVER.sort((a, b) => a.split("+").length - b.split("+").length || a.localeCompare(b)), "none"];

export function coverValue(t: Pick<PostTags, "cover_face" | "cover_text" | "cover_number">): string | null {
  if (t.cover_face === null || t.cover_text === null || t.cover_number === null) return null;
  return coverKey(t.cover_face, t.cover_text, t.cover_number);
}

export type Counted = Exclude<Variable, "topic">;
export const COUNTED: readonly Counted[] = [...HELD_STILL, "message", "source"];

/** Where a post's topic came from (slice 6). Own unless its idea has a competitor source. */
export const SOURCE_VALUES = ["own", "competitor-rebuttal", "competitor-take"] as const;
export type SourceValue = (typeof SOURCE_VALUES)[number];

export const VARIABLE_LABEL: Record<Variable, string> = {
  hook_type: "Hook type",
  onscreen_text: "On-screen text",
  cta_type: "CTA",
  post_style: "Post style",
  cover: "Cover",
  message: "Message",
  topic: "Topic",
  source: "Source",
};

/** The slug or combination as the page words it. */
const EXTRA_LABELS: Record<string, string> = {
  "new-format": "A new format",
  own: "Your own topic",
  "competitor-rebuttal": "Rebuttal of a competitor post",
  "competitor-take": "A competitor's topic, your take",
};
export const valueLabel = (value: string): string => TAG_LABELS[value] ?? EXTRA_LABELS[value] ?? value.replace(/^./, (c) => c.toUpperCase());

/** Every value a Reel brief can take for a variable. Reels never carry carousel or image. */
export function valuesOf(variable: Counted): readonly string[] {
  switch (variable) {
    case "hook_type": return HOOK_TYPES;
    case "onscreen_text": return ONSCREEN_TEXT;
    case "cta_type": return CTA_TYPES;
    case "post_style": return POST_STYLES.filter((s) => s !== "carousel" && s !== "image");
    case "message": return MESSAGES;
    case "cover": return COVER_VALUES;
    case "source": return SOURCE_VALUES;
  }
}

export type ValueCount = { value: string; won: number; lost: number; flat: number; total: number; share: number };
export type Evidence = Record<Counted, ValueCount[]>;

export type EvidencePost = WinnerPost & { source?: SourceValue };

function tagOf(p: EvidencePost, variable: Counted): string | null {
  if (variable === "cover") return coverValue(p);
  if (variable === "source") return p.source ?? "own";
  const v = p[variable];
  return v === "" ? null : v;
}

/** What a post counts as in the evidence: null unless it is a tagged Reel in the window whose views have settled enough to rank. */
export function countedOutcome(p: WinnerPost, scores: Map<string, PostScore>, since: number): Outcome | null {
  if (p.media_type !== "reel" || p.tagged_at === null || new Date(p.posted_at).getTime() < since) return null;
  const s = scores.get(p.id);
  return s && isEligible(s.multiplier) ? outcomeOf(s.status) : null;
}

export const withShare = (r: ValueCount): ValueCount => ({ ...r, share: r.total === 0 ? 0 : r.won / r.total });

/** Wins, losses and flats per value, over the counted Reels. */
export function evidenceCounts(posts: EvidencePost[], scores: Map<string, PostScore>, windowStart: Date, extra: ExtraOutcome[] = []): Evidence {
  const ev: Evidence = mapKeys(COUNTED, (v) => valuesOf(v).map((value) => ({ value, won: 0, lost: 0, flat: 0, total: 0, share: 0 })));
  const add = (variable: Counted, value: string | null, outcome: Outcome) => {
    const row = ev[variable].find((r) => r.value === value);
    if (!row) return;
    row[outcome] += 1;
    row.total += 1;
  };
  const since = windowStart.getTime();
  for (const p of posts) {
    const outcome = countedOutcome(p, scores, since);
    if (outcome) for (const variable of COUNTED) add(variable, tagOf(p, variable), outcome);
  }
  // A result that did not come from a normal post (a Trial Reel test) counts for its variable's row when it has one.
  // A topic extra has no row here: Evidence has no topic rows, and focusCounts counts those.
  for (const x of extra) {
    if (new Date(x.at).getTime() < since || !isOneOf(COUNTED, x.variable)) continue;
    add(x.variable, x.value, x.outcome);
  }
  return mapKeys(COUNTED, (v) => ev[v].map(withShare));
}

/** Best win share among values with enough posts (ties to the larger count); else the most used; else the first listed. */
function bestValue(rows: ValueCount[]): string {
  const enough = rows.filter((r) => r.total >= EXPLORE_BELOW);
  if (enough.length > 0) {
    return enough.reduce((a, b) => (b.share > a.share || (b.share === a.share && b.total > a.total) ? b : a)).value;
  }
  return rows.reduce((a, b) => (b.total > a.total ? b : a)).value;
}

export type HeldControl = Record<HeldStill, string>;
export type Control = HeldControl;
export function controlRecipe(ev: Evidence): Control {
  return mapKeys(HELD_STILL, (v) => bestValue(ev[v]));
}

export type Test = { variable: Variable; value: string; control: string };
export type LiveTest = { variable: string; value: string };

/** One ranked list: promising leads with thin evidence first, then untried values; topic only when nothing else is left. */
export function candidateTests(ev: Evidence, control: Control, live: LiveTest[]): Test[] {
  const held = new Set(live.map((l) => `${l.variable}:${l.value}`));
  const controls: Record<Counted, string> = { ...control, message: bestValue(ev.message), source: "own" };
  // Source is never proposed on its own: only a competitor post creates a source test.
  const all = COUNTED.filter((v) => v !== "source").flatMap((variable) =>
    ev[variable]
      .filter((r) => r.value !== controls[variable] && !held.has(`${variable}:${r.value}`))
      .map((r) => ({ test: { variable, value: r.value, control: controls[variable] }, row: r }))
  );
  const orderOf = (t: Test) => COUNTED.findIndex((v) => v === t.variable);
  const leads = all
    .filter((c) => c.row.won >= 1 && c.row.total < EXPLORE_BELOW)
    .sort((a, b) => b.row.share - a.row.share || a.row.total - b.row.total || orderOf(a.test) - orderOf(b.test));
  const untried = all.filter((c) => c.row.total === 0);
  const ranked = [...leads, ...untried].map((c) => c.test);
  if (ranked.length > 0) return ranked;
  return held.has("topic:new") ? [] : [{ variable: "topic", value: "new", control: "" }];
}

export type PlannedSlot = { slot: 1 | 2; test: Test; ideaId: string };

/** The day's control recipe and up to two tests on different variables, one per idea. `heldVariables` are the variables live slots already test today. */
export function pickDay(ev: Evidence, live: LiveTest[], ideaIds: string[], heldVariables: string[] = []): { control: Control; slots: PlannedSlot[] } {
  const control = controlRecipe(ev);
  const candidates = candidateTests(ev, control, live).filter((c) => !heldVariables.includes(c.variable));
  const slots: PlannedSlot[] = [];
  const first = candidates[0];
  if (first && ideaIds[0] !== undefined) {
    slots.push({ slot: 1, test: first, ideaId: ideaIds[0] });
    const second = candidates.find((c) => c.variable !== first.variable);
    if (second && ideaIds[1] !== undefined) slots.push({ slot: 2, test: second, ideaId: ideaIds[1] });
  }
  return { control, slots };
}

export function pickMoment(ev: Evidence, live: LiveTest[], heldVariables: string[] = []): { control: Control; test: Test } | null {
  const control = controlRecipe(ev);
  const test = candidateTests(ev, control, live).find((c) => !heldVariables.includes(c.variable));
  return test ? { control, test } : null;
}

/** A post style no listed value fits. A recipe value only: never written to a post's tags or counted. */
export const NEW_FORMAT = "new-format";

export type CompetitorTags = {
  hook_type: string;
  onscreen_text: string;
  cta_type: string;
  post_style: string;
  cover_face: boolean | null;
  cover_text: boolean | null;
  cover_number: boolean | null;
  tag_confidence: Record<string, number>;
  pushes_belief: string | null;
  format_note: string | null;
};

/**
 * What a competitor post tests. A format choice Miguel has barely tried, tagged with
 * confidence, makes a format test (his topic in their format); otherwise the test is the
 * source (their topic, his view, his proven format). Never both.
 */
export function competitorTest(post: CompetitorTags, ev: Evidence, control: Control, live: LiveTest[], heldVariables: string[] = []): Test {
  const topic: Test = { variable: "source", value: post.pushes_belief ? "competitor-rebuttal" : "competitor-take", control: "own" };
  if (post.format_note) return heldVariables.includes("post_style") ? topic : { variable: "post_style", value: NEW_FORMAT, control: control.post_style };
  const held = new Set(live.map((l) => `${l.variable}:${l.value}`));
  const conf = (k: string) => post.tag_confidence[k] ?? 0;
  for (const variable of HELD_STILL) {
    let value: string | null;
    let confidence: number;
    if (variable === "cover") {
      value = coverValue(post);
      confidence = Math.min(conf("cover_face"), conf("cover_text"), conf("cover_number"));
    } else {
      value = post[variable] === "" ? null : post[variable];
      confidence = conf(variable);
    }
    if (heldVariables.includes(variable) || value === null || value === control[variable] || confidence < LOW_CONFIDENCE) continue;
    if (!valuesOf(variable).includes(value)) continue;
    const row = ev[variable].find((r) => r.value === value);
    if (!row || row.total >= EXPLORE_BELOW || held.has(`${variable}:${value}`)) continue;
    return { variable, value, control: control[variable] };
  }
  return topic;
}

export function renderReason(test: Test, ev: Evidence): string {
  if (test.variable === "topic") return "Every form choice has enough evidence; a fresh topic is the open question.";
  if (test.variable === "source") return "A competitor's popular topic, told your way in your proven format.";
  const row = ev[test.variable].find((r) => r.value === test.value);
  if (!row || row.total === 0) return "No post in the last 90 days has tried this.";
  const thin = row.total < EXPLORE_BELOW ? " That is thin evidence, so it is worth testing." : "";
  const usual = test.control ? ` ${valueLabel(test.control)} is your usual choice.` : "";
  return `${valueLabel(test.value)} won ${row.won} of ${row.total} Reels in the last 90 days.${thin}${usual}`;
}

export type TallyRow = { variable: Counted; label: string; values: (ValueCount & { thin: boolean })[] };
export function tallyRows(ev: Evidence): TallyRow[] {
  return COUNTED.map((variable) => ({
    variable,
    label: VARIABLE_LABEL[variable],
    values: ev[variable].filter((r) => r.total > 0).map((r) => ({ ...r, thin: r.total < TALLY_THIN_BELOW })),
  }));
}

/** A brief is judged at the first figure matched at day 7 or later. */
export const JUDGE_DAY = 7;
/** With no day-7 figure this long after posting, the experiment is closed as unjudged. */
export const UNJUDGED_AFTER_DAYS = 14;

export type JudgeMetrics = { multiplier: number; day: number | null; mode: string; n_saves: number | null; n_watch: number | null };

/** Null means wait. The verdict is slice 1's status at day 7; saves and watch time ride along as figures. */
export function judgeExperiment(a: {
  postedAt: string;
  multiplier: Multiplier;
  normalized: Pick<NormalizedPost, "n_saves" | "n_watch"> | null;
  now: Date;
}): { status: "judged"; verdict: Verdict; judge_metrics: JudgeMetrics } | { status: "unjudged"; reason: string } | null {
  if (isEligible(a.multiplier)) {
    const outcome = outcomeOf(statusOf(a.multiplier));
    if (outcome) {
      return {
        status: "judged",
        verdict: outcome,
        judge_metrics: {
          multiplier: a.multiplier.n_views,
          day: a.multiplier.day,
          mode: a.multiplier.mode,
          n_saves: a.normalized?.n_saves ?? null,
          n_watch: a.normalized?.n_watch ?? null,
        },
      };
    }
  }
  const days = (a.now.getTime() - new Date(a.postedAt).getTime()) / 86_400_000;
  if (days >= UNJUDGED_AFTER_DAYS) return { status: "unjudged", reason: `No day-${JUDGE_DAY} figure after ${UNJUDGED_AFTER_DAYS} days.` };
  return null;
}

/** What a brief's recipe says about the post it produced. Confidence 0.8: above the low line, below a correction. */
export const BRIEF_TAG_CONFIDENCE = 0.8;

export function tagsFromRecipe(recipe: Record<string, string>, hook: string, now: Date) {
  const parts = (recipe.cover ?? "none").split("+");
  const flags = { cover_face: parts.includes("face"), cover_text: parts.includes("text"), cover_number: parts.includes("number") };
  const tags = {
    hook_type: recipe.hook_type ?? "",
    onscreen_text: recipe.onscreen_text ?? "",
    message: recipe.message ?? "",
    cta_type: recipe.cta_type ?? "",
    post_style: recipe.post_style === NEW_FORMAT ? "" : (recipe.post_style ?? ""),
    ...flags,
  };
  return {
    ...tags,
    hook_spoken: hook,
    hook_onscreen: "",
    tag_confidence: Object.fromEntries(Object.keys(tags).map((k) => [k, BRIEF_TAG_CONFIDENCE])) as Record<string, number>,
    tagged_at: now.toISOString(),
  };
}
