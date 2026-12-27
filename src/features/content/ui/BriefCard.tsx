"use client";

import Link from "next/link";
import { useState } from "react";
import { markPosted } from "@/features/content/data/actions";
import { skipBriefAction, swapBrief } from "@/features/content/data/today/today-actions";
import type { BriefView } from "@/features/content/data/today/today";
import { HELD_STILL, NEW_FORMAT, VARIABLE_LABEL, valueLabel } from "@/features/content/engine/experiments";

const btn = "min-h-11 px-4 rounded-lg border border-edge bg-card text-sm hover:bg-edge/60 disabled:opacity-50 disabled:cursor-not-allowed";
const chicagoDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" });
const times = (n: unknown) => (typeof n === "number" ? `${n.toFixed(2)}×` : "no figure");

export const VERDICT_LABEL = { won: "Won", lost: "Lost", flat: "Flat" } as const;

const insteadOf = (control: string | undefined) => (control ? ` instead of ${valueLabel(control)}` : "");

/** "Hook type: Paradox instead of Question" */
export function testInWords(b: Pick<BriefView, "variable" | "value" | "recipe"> & { competitor?: BriefView["competitor"] }): string {
  const control = insteadOf(b.recipe.control);
  if (b.variable === "topic") return "A topic the last 90 days have not covered";
  if (b.variable === "source") {
    return b.value === "competitor-rebuttal"
      ? "Source: rebuttal of a competitor post instead of your own topic"
      : "Source: a competitor's topic with your take instead of your own topic";
  }
  if (b.value === NEW_FORMAT) return `Post style: new format${b.competitor?.username ? ` from @${b.competitor.username}` : ""}${control}`;
  return `${VARIABLE_LABEL[b.variable]}: ${valueLabel(b.value)}${control}`;
}

function Inspiration({ competitor: c }: { competitor: NonNullable<BriefView["competitor"]> }) {
  return (
    <div className="text-sm text-sub mb-1">
      <a href={c.url} target="_blank" rel="noopener noreferrer" className="text-purple hover:underline">
        Inspired by @{c.username}, {c.multiple.toFixed(1)}× their typical views
      </a>
      {c.pushes_belief && <p>Pushes: {c.pushes_belief}</p>}
      {c.format_note && <p>New format: {c.format_note}</p>}
      {c.thin && <p>Thin baseline</p>}
    </div>
  );
}

function Outline({ beats }: { beats: { beat: string }[] }) {
  if (beats.length === 0) return null;
  return (
    <div className="mt-3">
      <p className="text-xs font-medium text-sub mb-1">What to say</p>
      <ul className="list-disc pl-5 text-sm space-y-0.5">
        {beats.map((b, i) => (
          <li key={i}>{b.beat}</li>
        ))}
      </ul>
    </div>
  );
}

function TheTest({ brief }: { brief: BriefView }) {
  const fixed = [...HELD_STILL.map((v) => [v, VARIABLE_LABEL[v]] as const), ["message", "Message"] as const];
  const held = fixed.filter(([v]) => v !== brief.variable).map(([v, label]) => `${label}: ${valueLabel(brief.recipe[v] ?? "none")}`);
  return (
    <div className="mt-3 rounded-lg bg-edge/40 p-3 text-sm">
      <p>
        <span className="font-medium">The test:</span> {testInWords(brief)}
      </p>
      {held.length > 0 && (
        <p className="text-sub mt-1">
          <span className="font-medium">Held still:</span> {held.join(" · ")}
        </p>
      )}
    </div>
  );
}

function Verdict({ brief }: { brief: BriefView }) {
  const m = brief.judge_metrics as { multiplier?: number; n_saves?: number | null; n_watch?: number | null; reason?: string };
  return (
    <p className="text-sm mt-2" role="status">
      {brief.verdict ? (
        <>
          <span className="font-semibold">{VERDICT_LABEL[brief.verdict]}.</span> Views {times(m.multiplier)} · Saves {times(m.n_saves)} · Watch time {times(m.n_watch)}.
        </>
      ) : (
        <span className="font-semibold">Unjudged. {m.reason}</span>
      )}{" "}
      {brief.post && (
        <Link href={`/content/performance/${brief.post.id}`} className="text-purple hover:underline">
          See the post
        </Link>
      )}
    </p>
  );
}

function Judgment({ brief }: { brief: BriefView }) {
  if (brief.status === "judged" || brief.status === "unjudged") return <Verdict brief={brief} />;
  return brief.judge_at ? <p className="text-sm mt-1">Judged on {chicagoDate(brief.judge_at)}.</p> : null;
}

function PostForm({ ideaId, onError, onClose }: { ideaId: string; onError: (error: string) => void; onClose: () => void }) {
  async function save(fd: FormData) {
    const { error } = await markPosted(fd);
    if (error) onError(error);
    else onClose();
  }
  return (
    <form action={save} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={ideaId} />
      <input name="url" autoFocus placeholder="Paste the post URL" aria-label="Post URL" className="flex-1 min-w-48 min-h-11 border border-edge rounded px-3 text-sm bg-card" />
      <button type="submit" className="min-h-11 px-4 rounded-lg bg-purple text-white text-sm">Save</button>
      <button type="button" onClick={onClose} className={btn}>Cancel</button>
    </form>
  );
}

type BriefAction = (fd: FormData) => Promise<{ error: string | null; message?: string }>;

function OpenBriefActions({ brief }: { brief: BriefView }) {
  const [busy, setBusy] = useState(false);
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function run(action: BriefAction) {
    const fd = new FormData();
    fd.set("id", brief.id);
    setBusy(true);
    setError(null);
    try {
      const r = await action(fd);
      if (r.error) setError(r.error);
      else if (r.message) setNote(r.message);
    } catch {
      setError("Something went wrong. Nothing changed; try again.");
    } finally {
      setBusy(false);
    }
  }
  const closeForm = () => {
    setPosting(false);
    setError(null);
  };

  return (
    <>
      {brief.status === "open" && (
        <div className="mt-3">
          {posting ? (
            <PostForm ideaId={brief.idea_id} onError={setError} onClose={closeForm} />
          ) : (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btn} disabled={busy} onClick={() => setPosting(true)}>Mark as posted</button>
              <button type="button" className={btn} disabled={busy} onClick={() => run(swapBrief)}>Swap the test</button>
              <button type="button" className={btn} disabled={busy} onClick={() => run(skipBriefAction)}>Skip</button>
            </div>
          )}
        </div>
      )}
      {note && <p role="status" className="text-sm mt-2">{note}</p>}
      {error && <p role="alert" className="text-sm text-red-600 mt-2">{error}</p>}
    </>
  );
}

export default function BriefCard({ brief }: { brief: BriefView }) {
  const { recipe, idea, competitor } = brief;
  const isMoment = brief.kind === "moment";
  return (
    <article className="bg-card border border-edge rounded-lg p-4 mb-4">
      <p className="text-xs uppercase tracking-wide text-purple mb-1">
        {isMoment ? "From today" : `Brief ${brief.slot}`}
        {brief.status === "posted" && " · Posted"}
      </p>
      {isMoment && brief.moment && <p className="text-sm text-sub mb-1">Moment: {brief.moment}</p>}
      {competitor && <Inspiration competitor={competitor} />}
      <p className="text-xs text-sub mb-2">
        {valueLabel(recipe.post_style ?? "")} · Cover: {valueLabel(recipe.cover ?? "none")} · CTA: {valueLabel(recipe.cta_type ?? "none")}
      </p>
      <h3 className="text-lg font-semibold break-words">{idea?.hook ?? "(idea removed)"}</h3>
      <Outline beats={idea?.outline ?? []} />
      <TheTest brief={brief} />
      {brief.reason && <p className="text-sm text-sub mt-2">{brief.reason}</p>}
      <Judgment brief={brief} />
      <OpenBriefActions brief={brief} />
    </article>
  );
}
