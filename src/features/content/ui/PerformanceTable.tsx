"use client";

import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import clsx from "clsx";
import type { NormalizedPost } from "@/features/content/engine/normalize";
import type { MultiplierMode, Status } from "@/features/content/engine/baseline";
import type { PostTags } from "@/features/content/engine/tags";
import { EvergreenBadge, StatusBadge, ThinBadge } from "./StatusBadge";
import TagChips from "./TagChips";
import TagEditor from "./TagEditor";
import type { Topic } from "@/features/content/data/topics";
import { fmtDate } from "@/shared/format";

export type TableRow = NormalizedPost & PostTags & {
  url: string;
  caption: string;
  idea_id: string | null;
  views: number | null;
  n_views: number | null;
  n_views_mode: MultiplierMode;
  n_views_day: number | null;
  n_views_thin: boolean;
  status: Status | null;
  evergreen: boolean;
};

type SortKey = "posted_at" | "platform" | "format" | "media_type" | "views" | "n_views" | "reach" | "n_saves" | "n_shares" | "n_watch" | "n_reach" | "status";
type Col = { key: SortKey; label: string; numeric?: boolean };
const COLS: Col[] = [
  { key: "posted_at", label: "Posted" },
  { key: "platform", label: "Platform" },
  { key: "format", label: "Format" },
  { key: "media_type", label: "Type" },
  { key: "views", label: "Views", numeric: true },
  { key: "n_views", label: "Views ×", numeric: true },
  { key: "reach", label: "Reach", numeric: true },
  { key: "n_saves", label: "Saves ×", numeric: true },
  { key: "n_shares", label: "Shares ×", numeric: true },
  { key: "n_watch", label: "Watch ×", numeric: true },
  { key: "n_reach", label: "Reach ×", numeric: true },
  { key: "status", label: "Status" },
];

const x = (v: number | null) => (v == null ? "–" : `${v.toFixed(2)}×`);
const whole = (v: number | null | undefined) => v?.toLocaleString("en-US") ?? "–";
const cell = "py-2 pr-3";
const numeric = "py-2 pr-3 text-right tabular-nums";
const link = "text-purple hover:underline";

type Sort = { key: SortKey; dir: 1 | -1 };
type PanelKind = "detail" | "edit";

/** Rows with no value go last in either direction. */
function compareBy({ key, dir }: Sort) {
  return (a: TableRow, b: TableRow): number => {
    const av = a[key];
    const bv = b[key];
    if (av == null || bv == null) return Number(av == null) - Number(bv == null);
    return (av < bv ? -1 : av > bv ? 1 : 0) * dir;
  };
}

function SortHeader({ col, sort, onSort }: { col: Col; sort: Sort; onSort: (sort: Sort) => void }) {
  const active = sort.key === col.key;
  const [aria, arrow] = !active ? (["none", ""] as const) : sort.dir === 1 ? (["ascending", " ↑"] as const) : (["descending", " ↓"] as const);
  return (
    <th aria-sort={aria} className={clsx("py-2 pr-3 font-normal", col.numeric && "text-right")}>
      <button type="button" onClick={() => onSort({ key: col.key, dir: active && sort.dir === -1 ? 1 : -1 })} className={clsx("hover:text-ink", active && "text-purple")}>
        {col.label}{arrow}
      </button>
    </th>
  );
}

function ViewsMultiple({ row: r }: { row: TableRow }) {
  if (r.n_views == null) return <>–</>;
  return (
    <>
      {x(r.n_views)}
      <span className="text-xs text-sub ml-1">{r.n_views_mode === "matched" ? `d${r.n_views_day}` : "settled"}</span>
      {r.n_views_thin && <span className="ml-1"><ThinBadge label="thin" /></span>}
    </>
  );
}

type RowProps = { row: TableRow; topics: Topic[]; back: string; panel: PanelKind | null; onPanel: (panel: PanelKind | null) => void };

function RowLinks({ row: r, back, panel, onPanel }: Omit<RowProps, "topics">) {
  const toggle = (kind: PanelKind) => () => onPanel(panel === kind ? null : kind);
  return (
    <>
      <a href={r.url} target="_blank" rel="noreferrer" className={link}>open</a>
      {r.idea_id && <Link href={`/content/ideas/${r.idea_id}`} className={`ml-2 ${link}`}>idea</Link>}
      {r.platform === "instagram" && (
        <>
          <Link href={`/content/performance/${r.id}${back ? `?back=${encodeURIComponent(back)}` : ""}`} className={`ml-2 ${link}`}>
            details
          </Link>
          <button type="button" onClick={toggle("detail")} aria-expanded={panel === "detail"} className={`ml-2 ${link}`}>
            hooks
          </button>
          <button type="button" onClick={toggle("edit")} aria-label="Edit tags" aria-expanded={panel === "edit"} className={`ml-2 ${link}`}>
            ✎
          </button>
        </>
      )}
    </>
  );
}

function PostRow(props: RowProps) {
  const { row: r, topics, panel, onPanel } = props;
  return (
    <>
      <tr>
        <td className={`${cell} whitespace-nowrap`}>{fmtDate(r.posted_at)}</td>
        <td className={cell}>{r.platform}</td>
        <td className={cell}>{r.format || "feed"}</td>
        <td className={cell}>{r.media_type || "–"}</td>
        <td className={cell}><TagChips row={r} topics={topics} /></td>
        <td className={numeric}>{whole(r.views)}</td>
        <td className={`${numeric} whitespace-nowrap`}><ViewsMultiple row={r} /></td>
        <td className={numeric}>{whole(r.reach)}</td>
        {[r.n_saves, r.n_shares, r.n_watch, r.n_reach].map((v, i) => <td key={i} className={numeric}>{x(v)}</td>)}
        <td className={`${cell} whitespace-nowrap`}>
          <span className="inline-flex items-center gap-1">
            <StatusBadge status={r.status} />
            {r.evergreen && <EvergreenBadge />}
          </span>
        </td>
        <td className="py-2 whitespace-nowrap"><RowLinks {...props} /></td>
      </tr>
      {panel && (
        <tr>
          <td colSpan={COLS.length + 2} className="pb-3">
            {panel === "edit" ? <TagEditor id={r.id} row={r} topics={topics} onDone={() => onPanel(null)} /> : <Hooks row={r} />}
          </td>
        </tr>
      )}
    </>
  );
}

function Hooks({ row }: { row: TableRow }) {
  return (
    <dl className="grid gap-1 text-sm py-2 sm:grid-cols-[8rem_1fr]">
      <dt className="text-sub">Spoken hook</dt>
      <dd>{row.hook_spoken || "–"}</dd>
      <dt className="text-sub">On-screen hook</dt>
      <dd>{row.hook_onscreen || "–"}</dd>
    </dl>
  );
}

export default function PerformanceTable({ rows, topics = [] }: { rows: TableRow[]; topics?: Topic[] }) {
  // The page keeps the current filters in `back`, so its Back link returns to the same view.
  const qs = useSearchParams().toString();
  const back = qs ? `?${qs}` : "";
  const [sort, setSort] = useState<Sort>({ key: "posted_at", dir: -1 });
  const sorted = useMemo(() => [...rows].sort(compareBy(sort)), [rows, sort]);
  // One open panel at a time: a row's hook text, or its tag editor.
  const [open, setOpen] = useState<{ id: string; panel: PanelKind } | null>(null);

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-sub">
            {COLS.map((c) => (
              <Fragment key={c.key}>
                <SortHeader col={c} sort={sort} onSort={setSort} />
                {c.key === "media_type" && <th className="py-2 pr-3 font-normal">Tags</th>}
              </Fragment>
            ))}
            <th />
          </tr>
        </thead>
        <tbody className="divide-y divide-edge">
          {sorted.map((r) => (
            <PostRow
              key={r.id}
              row={r}
              topics={topics}
              back={back}
              panel={open?.id === r.id ? open.panel : null}
              onPanel={(panel) => setOpen(panel && { id: r.id, panel })}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
