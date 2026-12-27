import { CTA_TYPES, HOOK_TYPES, MESSAGES, ONSCREEN_TEXT, POST_STYLES, type PostTags } from "@/features/content/engine/tags";
import type { Topic } from "../topics";

// The correction form sends each field beside an `orig_<field>` twin, so only
// what Miguel changed is written and locked.

const SELECTS = {
  hook_type: HOOK_TYPES,
  onscreen_text: ONSCREEN_TEXT,
  message: MESSAGES,
  cta_type: CTA_TYPES,
  post_style: POST_STYLES,
} as const;
const COVERS = ["cover_face", "cover_text", "cover_number"] as const;
const TEXTS = ["hook_spoken", "hook_onscreen"] as const;
const MAX_HOOK = 500;

const field = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" ? v : "";
};

/** The field's value when Miguel changed it to something; "" (an attempt to clear) counts as unchanged. */
function changed(fd: FormData, name: string): string | null {
  const value = field(fd, name);
  return value === field(fd, `orig_${name}`) || value === "" ? null : value;
}

class FormError extends Error {}
const spaced = (name: string) => name.replace(/_/g, " ");

function selectPatch(fd: FormData): Partial<PostTags> {
  return Object.fromEntries(
    Object.entries(SELECTS).flatMap(([name, list]) => {
      const value = changed(fd, name);
      if (value === null) return [];
      if (!(list as readonly string[]).includes(value)) throw new FormError(`"${value}" is not a valid ${spaced(name)}.`);
      return [[name, value]];
    })
  );
}

/** A changed topic must be listed under the post's message: the one in this save when it changed too, else the stored one (`orig_message`). */
function topicPatch(fd: FormData, topics: Topic[], message: string): Partial<PostTags> {
  const topic = changed(fd, "topic");
  if (topic === null) return {};
  if (!topics.some((t) => t.slug === topic && t.pillar === message)) throw new FormError("Pick a topic that belongs to the post's message.");
  return { topic };
}

function coverPatch(fd: FormData): Partial<PostTags> {
  return Object.fromEntries(
    COVERS.flatMap((name) => {
      const value = changed(fd, name);
      if (value === null) return [];
      if (value !== "yes" && value !== "no") throw new FormError(`Invalid ${spaced(name)}.`);
      return [[name, value === "yes"]];
    })
  );
}

/** Hook text may be cleared, unlike a tag. */
function textPatch(fd: FormData): Partial<PostTags> {
  return Object.fromEntries(
    TEXTS.filter((name) => field(fd, name) !== field(fd, `orig_${name}`)).map((name) => {
      const value = field(fd, name).trim();
      if (value.length > MAX_HOOK) throw new FormError(`${spaced(name)} is over ${MAX_HOOK} characters.`);
      return [name, value];
    })
  );
}

/** `topics` is the owner's list. */
export function readTagForm(fd: FormData, topics: Topic[] = []): { id: string; patch: Partial<PostTags> } | { error: string } {
  const id = field(fd, "id");
  if (!id) return { error: "Missing post." };
  try {
    const selects = selectPatch(fd);
    const patch = { ...selects, ...topicPatch(fd, topics, selects.message ?? field(fd, "orig_message")), ...coverPatch(fd), ...textPatch(fd) };
    return Object.keys(patch).length === 0 ? { error: "Nothing changed." } : { id, patch };
  } catch (e) {
    if (e instanceof FormError) return { error: e.message };
    throw e;
  }
}
