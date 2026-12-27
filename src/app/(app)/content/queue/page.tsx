import Link from "next/link";
import clsx from "clsx";
import { requireContentOwner } from "@/features/content/data/owner";
import { loadDraftStates, loadQueued, loadSharpenStates } from "@/features/content/data/queries";
import ContentTabs from "@/features/content/ui/ContentTabs";
import QueueCard from "@/features/content/ui/QueueCard";
import SharpenPanel from "@/features/content/ui/SharpenPanel";
import { FORMATS, FORMAT_LABEL, type Format } from "@/features/content/engine/types";
import { isOneOf, mapKeys } from "@/shared/guards";

export default async function ContentQueuePage({ searchParams }: { searchParams: { format?: string } }) {
  const { supabase, user } = await requireContentOwner();
  const format: Format = isOneOf(FORMATS, searchParams.format) ? searchParams.format : "reel";

  const all = await loadQueued(supabase, user.id);
  const counts = mapKeys(FORMATS, (f) => all.filter((i) => i.format === f).length);
  const list = all.filter((i) => i.format === format);
  const drafts = await loadDraftStates(supabase, user.id, list.map((i) => i.id));
  const sharp = await loadSharpenStates(supabase, user.id, list, new Date());

  return (
    <div className="max-w-3xl">
      <h1 className="text-xl font-semibold mb-2">Content</h1>
      <ContentTabs />
      <div className="flex gap-1 mb-4">
        {FORMATS.map((f) => (
          <Link
            key={f}
            href={`/content/queue?format=${f}`}
            className={clsx(
              "text-sm px-3 py-1 rounded-full border",
              f === format ? "bg-purple text-white border-purple" : "border-edge text-sub hover:text-ink"
            )}
          >
            {FORMAT_LABEL[f]} <span className="opacity-70">{counts[f]}</span>
          </Link>
        ))}
      </div>
      {list.length === 0 ? (
        <p className="text-sm text-sub">Nothing queued for {FORMAT_LABEL[format]} yet. Like an idea in the Inbox to add one.</p>
      ) : (
        list.map((idea, i) => (
          <QueueCard
            key={idea.id}
            idea={idea}
            position={i}
            total={list.length}
            draft={drafts[idea.id] ?? null}
            sharpenSlot={<SharpenPanel ideaId={idea.id} sharpen={sharp.sharpens[idea.id] ?? null} blocked={sharp.blocked[idea.id] ?? null} />}
          />
        ))
      )}
    </div>
  );
}
