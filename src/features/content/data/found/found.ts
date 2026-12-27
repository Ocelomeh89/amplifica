import { createHash } from "node:crypto";
import { IDEAS_PROMPT } from "@/features/content/engine/prompts/ideas";
import { angleBlock, type Angle } from "@/features/content/engine/angle";
import { chicagoIsoDate } from "@/features/content/engine/best-times";
import { MAX_UPLOAD_BYTES, checkText, fileKind, normalizeUrl, safeFilename } from "@/features/content/engine/found";
import { foundOutputSchema, renderUserTurn, toIngestPayload, type FoundContext } from "@/features/content/engine/found-ideas";
import { externalIdFromUrl, platformFromUrl } from "@/features/content/engine/posts";
import { extractReadable } from "@/features/content/engine/readable";
import type { ContentSourceInsert } from "@/shared/supabase/database.types";
import type { IdeaGenerator } from "../claude";
import { toJson } from "../db";
import { ingestPayload, type IngestDb } from "../ingest";

// One flow for "ideas from something Miguel found": resolve the text, ask
// Claude, validate, then write through the same ingest the routines use.
// Nothing is written until Claude's answer has validated, so a failure at any
// earlier step leaves no trace.

export type FoundOptions = { note: string; angle: Angle; competitor: string };
export type FoundInput = (
  | { kind: "url"; url: string }
  | { kind: "upload"; filename: string; bytes: Uint8Array }
  | { kind: "again"; sourceId: string }
) &
  FoundOptions;

export type StoredSource = {
  id: string;
  kind: string;
  external_id: string;
  title: string;
  url: string | null;
  status: string;
  meta: Record<string, unknown>;
};

export interface FoundDeps {
  now(): Date;
  fetchPage(url: string): Promise<{ html: string; finalUrl: string }>;
  videoMeta(videoId: string): Promise<{ title: string; description: string } | null>;
  getSource(ref: { id: string } | { kind: ContentSourceInsert["kind"]; external_id: string }): Promise<StoredSource | null>;
  /** Replaces the source's meta. Needed because source upserts are insert-ignore. */
  setMeta(id: string, meta: Record<string, unknown>): Promise<void>;
  storeFile(path: string, bytes: Uint8Array, mime: string): Promise<void>;
  loadFile(path: string): Promise<Uint8Array>;
  context(): Promise<FoundContext>;
  generator: IdeaGenerator;
  ingestDb: IngestDb;
}

export type FoundResult = { ok: true; count: number; sourceId: string; ideaIds: string[] } | { ok: false; error: string };

type Resolved = {
  kind: "url" | "upload";
  external_id: string;
  title: string;
  url: string | null;
  text: string;
  pdf: Uint8Array | null;
  meta: Record<string, unknown>;
  existing: StoredSource | null;
  file: { path: string; bytes: Uint8Array; mime: string } | null;
};
/** A reason Miguel can act on. Every resolver throws one; the two entry points turn it into `{ ok: false }`. */
class FoundError extends Error {}

const DENIED = "That source is denied. Remove the deny first if you want ideas from it.";
const failure = (e: unknown): { ok: false; error: string } => ({ ok: false, error: e instanceof Error ? e.message : "Something went wrong. Nothing was saved." });
const textOf = (v: unknown): string => (typeof v === "string" ? v : "");

function readable(body: string, min?: number): string {
  const checked = checkText(body, min);
  if (!checked.ok) throw new FoundError(checked.error);
  return checked.text;
}

const YOUTUBE_MIN_CHARS = 40;
const EXCERPT_CHARS = 2000;

type ResolveDeps = Pick<FoundDeps, "fetchPage" | "videoMeta" | "getSource">;

async function readPage(deps: ResolveDeps, url: string): Promise<{ title: string; text: string }> {
  if (platformFromUrl(url) === "youtube") {
    const video = await deps.videoMeta(externalIdFromUrl(url, "youtube"));
    if (!video) throw new FoundError("Couldn't read that YouTube video. Check the link, and that YOUTUBE_API_KEY is set.");
    return { title: video.title, text: readable(`${video.title}\n\n${video.description}`, YOUTUBE_MIN_CHARS) };
  }
  const page = await deps.fetchPage(url);
  const { title, text } = extractReadable(page.html, page.finalUrl);
  return { title, text: readable(text) };
}

const optionsOf = ({ note, angle, competitor }: FoundOptions): FoundOptions => ({ note, angle, competitor });

async function resolveUrl(deps: ResolveDeps, input: Extract<FoundInput, { kind: "url" }>): Promise<Resolved> {
  const norm = normalizeUrl(input.url);
  if (!norm.ok) throw new FoundError(norm.error);
  const { url } = norm;
  const { title, text } = await readPage(deps, url);
  const existing = await deps.getSource({ kind: "url", external_id: url });
  return { kind: "url", external_id: url, title, url, text, pdf: null, meta: { text, ...optionsOf(input) }, existing, file: null };
}

async function resolveUpload(deps: ResolveDeps, userId: string, input: Extract<FoundInput, { kind: "upload" }>): Promise<Resolved> {
  const { filename, bytes } = input;
  const kind = fileKind(filename);
  if (!kind) throw new FoundError("Upload a PDF, a .txt, or a .md file.");
  if (bytes.length === 0) throw new FoundError("That file is empty.");
  if (bytes.length > MAX_UPLOAD_BYTES) throw new FoundError(`That file is over ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const path = `${userId}/${hash}/${safeFilename(filename)}`;
  const isPdf = kind === "pdf";
  const mime = isPdf ? "application/pdf" : "text/plain";
  const text = isPdf ? "" : readable(new TextDecoder().decode(bytes));
  return {
    kind: "upload",
    external_id: hash,
    title: filename,
    url: null,
    text,
    pdf: isPdf ? bytes : null,
    meta: { text, ...optionsOf(input), filename, mime, storage_path: path },
    existing: await deps.getSource({ kind: "upload", external_id: hash }),
    file: { path, bytes, mime },
  };
}

/** What a stored source was made from: its PDF, or its saved text. */
async function storedContent(deps: FoundDeps, meta: StoredSource["meta"]): Promise<Pick<Resolved, "text" | "pdf">> {
  if (meta.mime === "application/pdf") {
    const path = textOf(meta.storage_path);
    if (!path) throw new FoundError("That PDF is no longer in storage.");
    return { text: "", pdf: await deps.loadFile(path) };
  }
  const text = textOf(meta.text);
  if (!text) throw new FoundError("No saved text for that source. Paste it in again.");
  return { text, pdf: null };
}

async function resolveAgain(deps: FoundDeps, input: Extract<FoundInput, { kind: "again" }>): Promise<Resolved> {
  const src = await deps.getSource({ id: input.sourceId });
  if (!src || (src.kind !== "url" && src.kind !== "upload")) throw new FoundError("That source can't be generated again.");
  const { kind, external_id, title, url, meta } = src;
  return { kind, external_id, title, url, ...(await storedContent(deps, meta)), meta: { ...meta, ...optionsOf(input) }, existing: src, file: null };
}

function resolve(deps: FoundDeps, userId: string, input: FoundInput): Promise<Resolved> {
  switch (input.kind) {
    case "url":
      return resolveUrl(deps, input);
    case "upload":
      return resolveUpload(deps, userId, input);
    case "again":
      return resolveAgain(deps, input);
  }
}

async function askForIdeas(deps: FoundDeps, { title, url, text, pdf }: Resolved, input: FoundInput) {
  const raw = await deps.generator.generate({
    system: IDEAS_PROMPT,
    text: renderUserTurn({ title, url, text, note: input.note, angleBlock: angleBlock(input.angle, input.competitor), context: await deps.context(), isPdf: pdf !== null }),
    pdf: pdf ? { base64: Buffer.from(pdf).toString("base64") } : undefined,
  });
  const parsed = foundOutputSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const first = parsed.error.issues[0];
  throw new FoundError(`Claude's answer didn't fit the idea format (${first?.path.join(".") || "answer"}: ${first?.message}). Nothing was saved; try again.`);
}

/**
 * The ideas are in the Inbox by now, so a failure here must not turn into an error. Mining is marked here, after the
 * ideas exist, so a failed insert leaves the source unmined.
 */
async function recordMined(deps: FoundDeps, { kind, external_id, existing }: Resolved, meta: Record<string, unknown>, now: Date): Promise<void> {
  try {
    if (!existing || existing.status === "allowed") await deps.ingestDb.markMined([{ kind, external_id, mined_at: now.toISOString() }]);
    if (existing) await deps.setMeta(existing.id, meta);
  } catch (e) {
    console.error("found content: bookkeeping failed after ideas were written", e instanceof Error ? e.message : "unknown error");
  }
}

export async function mineFound(deps: FoundDeps, userId: string, input: FoundInput): Promise<FoundResult> {
  try {
    const resolved = await resolve(deps, userId, input);
    if (resolved.existing?.status === "denied") throw new FoundError(DENIED);
    const { kind, external_id, title, url, file } = resolved;
    const answer = await askForIdeas(deps, resolved, input);

    // A PDF's text is not stored, so keep Claude's excerpt for display. On a re-mine the
    // existing excerpt is kept when Claude returns none.
    const excerpt = (answer.source_excerpt ?? "").slice(0, EXCERPT_CHARS);
    const kept = typeof resolved.meta.text === "string" ? resolved.meta.text : "";
    const meta = resolved.pdf ? { ...resolved.meta, text: excerpt || kept } : resolved.meta;
    const now = deps.now();
    const payload = toIngestPayload(answer, { kind, external_id, title, url, meta, mined_at: null }, input.angle, chicagoIsoDate(now));

    if (file) await deps.storeFile(file.path, file.bytes, file.mime);
    const { ideas, sources } = await ingestPayload(deps.ingestDb, payload, userId);
    await recordMined(deps, resolved, meta, now);
    return { ok: true, count: ideas.length, sourceId: sources[0].id, ideaIds: ideas.map((i) => i.id) };
  } catch (e) {
    return failure(e);
  }
}

export type QueueDeps = ResolveDeps & Pick<FoundDeps, "setMeta" | "storeFile" | "ingestDb">;
export type QueueResult = { ok: true; message: string } | { ok: false; error: string };

/** Why a source already on file cannot be queued, or null when it is queued already and only needs its details updated. */
function queueBlock({ status }: StoredSource): string | null {
  if (status === "allowed") return null;
  if (status === "denied") return DENIED;
  if (status === "mined") return "Already mined. To get new ideas from it, run /content-found with the link and a new angle.";
  return "That source is waiting for a decision on the Sources page.";
}

/** No file was stored for this paste, so keep the file reference the existing row already points at. */
const keptFile = ({ filename, storage_path }: StoredSource["meta"]) => ({ ...(filename !== undefined && { filename }), ...(storage_path !== undefined && { storage_path }) });

/**
 * Queue mode: resolve the text exactly as mineFound does, then stop before
 * Claude. The source is saved `allowed` and unmined; Claude Code turns the
 * queue into ideas later (routines/content-found.md). Never throws, and
 * writes nothing unless the source resolved and passed every check.
 */
export async function queueFound(deps: QueueDeps, userId: string, input: Extract<FoundInput, { kind: "url" | "upload" }>): Promise<QueueResult> {
  try {
    const resolved = input.kind === "url" ? await resolveUrl(deps, input) : await resolveUpload(deps, userId, input);
    const { kind, external_id, title, url, pdf, meta, existing, file } = resolved;
    if (pdf) throw new FoundError("Queue mode takes links and .txt or .md files. For a PDF, run /content-found with the file path, or set an API key.");
    if (existing) {
      const blocked = queueBlock(existing);
      if (blocked) throw new FoundError(blocked);
      await deps.setMeta(existing.id, { ...meta, ...keptFile(existing.meta) });
      return { ok: true, message: "Already queued; updated." };
    }
    if (file) await deps.storeFile(file.path, file.bytes, file.mime);
    await deps.ingestDb.upsertSources([{ user_id: userId, kind, external_id, title, url, status: "allowed", meta: toJson(meta) }]);
    return { ok: true, message: "Added to the queue. Ideas come with Monday's run, or run /content-found now." };
  } catch (e) {
    return failure(e);
  }
}
