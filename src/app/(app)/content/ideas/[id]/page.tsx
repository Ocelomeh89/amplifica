import Link from "next/link";
import { notFound } from "next/navigation";
import { requireContentOwner } from "@/features/content/data/owner";
import { loadIdea, loadIdeaContext, loadIdeaDraft, loadSharpenStates } from "@/features/content/data/queries";
import ContentTabs from "@/features/content/ui/ContentTabs";
import IdeaCard from "@/features/content/ui/IdeaCard";
import SharpenPanel from "@/features/content/ui/SharpenPanel";
import DraftPanel from "@/features/content/ui/DraftPanel";
import FormatBadge from "@/features/content/ui/FormatBadge";
import MetricsPanel from "@/features/content/ui/MetricsPanel";
import GateCheck from "@/features/content/ui/GateCheck";
import Card from "@/shared/ui/Card";
import { fmtDate } from "@/shared/format";

type IdeaContext = Awaited<ReturnType<typeof loadIdeaContext>>;

function StatusCard({ idea, post }: { idea: NonNullable<Awaited<ReturnType<typeof loadIdea>>>; post: IdeaContext["post"] }) {
  return (
    <Card title="Status">
      <dl className="text-sm grid grid-cols-2 gap-2">
        <dt className="text-sub">Status</dt><dd>{idea.status}{idea.queue_rank ? ` (rank ${idea.queue_rank})` : ""}</dd>
        <dt className="text-sub">Batch</dt><dd>{idea.batch_date}</dd>
        {idea.feedback_reason && (<><dt className="text-sub">Pass reason</dt><dd>{idea.feedback_reason}</dd></>)}
        {idea.hook_alt && (<><dt className="text-sub">Trial hook</dt><dd>{idea.hook_alt}</dd></>)}
        {post && (
          <>
            <dt className="text-sub">Posted</dt>
            <dd>
              <a href={post.url} target="_blank" rel="noreferrer" className="text-purple hover:underline">{post.platform}</a>
              {" "}{fmtDate(post.posted_at)}
            </dd>
          </>
        )}
      </dl>
    </Card>
  );
}

function SourceCard({ source }: { source: NonNullable<IdeaContext["source"]> }) {
  const name = source.title || source.external_id;
  return (
    <Card title="Source">
      <div className="text-sm flex items-center gap-2">
        <span className="text-[10px] uppercase text-sub">{source.kind}</span>
        {source.url ? <a href={source.url} target="_blank" rel="noreferrer" className="text-purple hover:underline">{name}</a> : <span>{name}</span>}
        {source.occurred_at && <span className="text-sub text-xs">{fmtDate(source.occurred_at)}</span>}
      </div>
    </Card>
  );
}

export default async function ContentIdeaPage({ params }: { params: { id: string } }) {
  const { supabase, user } = await requireContentOwner();

  const idea = await loadIdea(supabase, user.id, params.id);
  if (!idea) notFound();

  const { source, mates, post, snapshot } = await loadIdeaContext(supabase, user.id, idea);
  const draft = await loadIdeaDraft(supabase, user.id, idea.id);
  const sharp = await loadSharpenStates(supabase, user.id, [idea], new Date());
  // Only an Inbox or queued idea can be sharpened; posted and passed ideas show no button.
  const canSharpen = idea.status === "inbox" || idea.status === "queued";

  return (
    <div className="max-w-3xl">
      <h1 className="text-xl font-semibold mb-2">Content</h1>
      <ContentTabs />
      <Link href="/content" className="text-xs text-sub hover:underline">← Inbox</Link>

      <div className="mt-3">
        <IdeaCard
          idea={idea}
          sourceUrl={source?.url ?? null}
          siblings={mates.map((m) => ({ id: m.id, format: m.format }))}
          sharpenSlot={
            canSharpen ? <SharpenPanel ideaId={idea.id} sharpen={sharp.sharpens[idea.id] ?? null} blocked={sharp.blocked[idea.id] ?? null} /> : null
          }
        />
      </div>

      <GateCheck gate={idea.gate} original={idea.gate_original} />

      <StatusCard idea={idea} post={post} />

      <Card title="Draft">
        <DraftPanel ideaId={idea.id} status={idea.status} draft={draft} obsidianPath={idea.obsidian_path} />
      </Card>

      {post && (
        <Card title="Metrics">
          <MetricsPanel platform={post.platform} metrics={snapshot?.latest ?? {}} capturedAt={snapshot?.latest_at ?? null} />
        </Card>
      )}

      {source && <SourceCard source={source} />}

      {mates.length > 0 && (
        <Card title="Same recording">
          <ul className="text-sm space-y-1">
            {mates.map((m) => (
              <li key={m.id} className="flex items-center gap-2">
                <FormatBadge format={m.format} />
                <Link href={`/content/ideas/${m.id}`} className="hover:underline truncate">{m.hook}</Link>
                <span className="text-xs text-sub ml-auto">{m.status}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
