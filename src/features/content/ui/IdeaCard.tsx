"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import clsx from "clsx";
import { ThumbsUp, ThumbsDown } from "lucide-react";
import type { ContentIdea } from "@/shared/supabase/database.types";
import type { Format, OutlineBeat } from "@/features/content/engine/types";
import { likeIdea, passIdea } from "@/features/content/data/actions";
import { fromJson } from "@/features/content/data/db";
import FormatBadge from "./FormatBadge";
import { gateLine } from "@/features/content/engine/brand";

export type IdeaCardProps = {
  idea: ContentIdea;
  sourceUrl: string | null;
  siblings: { id: string; format: Format }[];
  focused?: boolean;
  /** When set, the card's own Pass button is not the only way in: the list
   *  can open the reason box from the keyboard. */
  passOpen?: boolean;
  onPassOpenChange?: (open: boolean) => void;
  badge?: string | null;
  rank?: number;
  /** The Sharpen panel for this idea, built by the page so the card stays free of server-action imports. */
  sharpenSlot?: ReactNode;
};

function Badges({ idea, badge, rank }: Pick<IdeaCardProps, "idea" | "badge" | "rank">) {
  const gate = gateLine(idea.gate);
  return (
    <div className="flex items-center gap-2 mb-2">
      {rank !== undefined && <span className="text-[11px] font-semibold text-sub">#{rank}</span>}
      <FormatBadge format={idea.format} />
      {badge && <span className="text-[10px] uppercase tracking-wide text-purple">{badge}</span>}
      {gate && <span className="text-[10px] text-sub">{gate}</span>}
      {!gate && idea.pillar && <span className="text-[10px] text-sub uppercase tracking-wide">{idea.pillar}</span>}
      {idea.hook_type && <span className="text-[10px] text-sub">{idea.hook_type}</span>}
      <span className="ml-auto text-[10px] text-sub">score {idea.score.toFixed(2)}</span>
    </div>
  );
}

function Quote({ text, source, url }: { text: string; source: string; url: string | null }) {
  const cited = url ? <a href={url} target="_blank" rel="noreferrer" className="text-purple hover:underline">{source}</a> : source;
  return (
    <blockquote className="text-sm border-l-2 border-amethyst pl-3 text-sub italic mb-3">
      “{text}”
      {source && <span className="not-italic"> {cited}</span>}
    </blockquote>
  );
}

/** Like and Pass, or why the brand gate allows neither. */
function Verdict({ idea, passOpen, setPassOpen }: { idea: ContentIdea; passOpen: boolean; setPassOpen: (open: boolean) => void }) {
  if (idea.status === "gating") return <p className="text-sm text-sub">Waiting for the brand check.</p>;
  if (idea.status === "gate_failed") return <p className="text-sm text-sub">Didn&apos;t pass the brand check. Archive it from Performance.</p>;
  return (
    <div className="flex items-start gap-2">
      <form action={likeIdea}>
        <input type="hidden" name="id" value={idea.id} />
        <button type="submit" className="bg-purple hover:bg-purple/90 text-white text-sm px-3 py-1.5 rounded inline-flex items-center gap-1">
          <ThumbsUp className="w-4 h-4" /> Like
        </button>
      </form>
      {passOpen ? (
        <form action={passIdea} className="flex items-center gap-2 flex-1">
          <input type="hidden" name="id" value={idea.id} />
          <input name="reason" autoFocus placeholder="Why not? One line trains taste." className="flex-1 border border-edge rounded px-2 py-1.5 text-sm bg-card" />
          <button type="submit" className="text-sm px-3 py-1.5 rounded bg-edge hover:bg-edge/70">Pass</button>
          <button type="button" onClick={() => setPassOpen(false)} className="text-xs text-sub hover:underline">Cancel</button>
        </form>
      ) : (
        <button type="button" onClick={() => setPassOpen(true)} className="text-sm px-3 py-1.5 rounded text-sub hover:bg-edge inline-flex items-center gap-1">
          <ThumbsDown className="w-4 h-4" /> Pass
        </button>
      )}
    </div>
  );
}

export default function IdeaCard({ idea, sourceUrl, siblings, focused, passOpen, onPassOpenChange, badge, rank, sharpenSlot }: IdeaCardProps) {
  const [localOpen, setLocalOpen] = useState(false);
  const outline = Array.isArray(idea.outline) ? fromJson<OutlineBeat[]>(idea.outline) : [];

  return (
    <article
      data-idea-id={idea.id}
      className={clsx(
        "bg-card border rounded-lg p-4 mb-3",
        focused ? "border-purple ring-1 ring-purple" : "border-edge"
      )}
    >
      <Badges idea={idea} badge={badge} rank={rank} />

      <Link href={`/content/ideas/${idea.id}`} className="block">
        <h3 className="font-display text-lg leading-snug mb-1">{idea.hook}</h3>
        <div className="text-xs text-sub mb-3">{idea.title}</div>
      </Link>

      <dl className="text-sm grid gap-1 mb-3">
        <div><dt className="inline text-sub">Attacks: </dt><dd className="inline">{idea.belief_attacked}</dd></div>
        <div><dt className="inline text-sub">Listener gets: </dt><dd className="inline">{idea.value_to_listener}</dd></div>
        <div><dt className="inline text-sub">Stops the scroll because: </dt><dd className="inline">{idea.why_it_stops}</dd></div>
      </dl>

      {outline.length > 0 && (
        <ol className="text-sm list-decimal pl-5 mb-3 text-ink/90">
          {outline.map((b, i) => (
            <li key={i}>{b.beat}{b.note ? <span className="text-sub"> ({b.note})</span> : null}</li>
          ))}
        </ol>
      )}

      {idea.quote && <Quote text={idea.quote} source={idea.quote_ref} url={sourceUrl} />}

      {siblings.length > 0 && (
        <div className="flex items-center gap-1 mb-3 text-xs text-sub">
          Same recording:
          {siblings.map((s) => (
            <Link key={s.id} href={`/content/ideas/${s.id}`}>
              <FormatBadge format={s.format} />
            </Link>
          ))}
        </div>
      )}

      <Verdict idea={idea} passOpen={passOpen ?? localOpen} setPassOpen={onPassOpenChange ?? setLocalOpen} />
      {sharpenSlot}
    </article>
  );
}
