import { RECENT_HOOK_DAYS } from "@/features/content/engine/recreate";
import type { ActiveFocus } from "@/features/content/engine/focus";
import { DAY } from "./job";
import { queries, type Client } from "./db";
import { activeFocus } from "./review/focus";
import { supabaseFocusDb } from "./review/supabase-focus-db";

// Reads more than one slice makes. Every query filters by the owner: background jobs use the admin
// client, which bypasses RLS, so this filter is what keeps them to Miguel's rows.

const HOOKS_EACH = 40;

export type Hooks = { hook_spoken: string; hook_onscreen: string; hook_used: string };
export const hookOf = (p: Hooks) => p.hook_spoken || p.hook_onscreen || p.hook_used;

export async function loadFocus(client: Client, userId: string, day: string): Promise<ActiveFocus> {
  return activeFocus(await supabaseFocusDb(client, userId).rows(), day);
}

/** Miguel's approved taste rules, best evidence first. */
export async function loadActiveRules(client: Client, userId: string, scope: string): Promise<string[]> {
  const rules = client.from("content_taste_rules").select("rule").eq("user_id", userId).eq("status", "active");
  return (await queries(scope).rows("rules", rules.order("evidence_count", { ascending: false }))).map((r) => r.rule);
}

/** Hooks of waiting ideas and of posts from the last weeks, so a new one does not repeat them. */
export async function loadRecentHooks(client: Client, userId: string, scope: string, posts: (Hooks & { posted_at: string })[], now: Date): Promise<string[]> {
  const since = new Date(now.getTime() - RECENT_HOOK_DAYS * DAY);
  const ideas = await queries(scope).rows(
    "recent",
    client
      .from("content_ideas")
      .select("hook")
      .eq("user_id", userId)
      .in("status", ["inbox", "queued"])
      .gte("created_at", since.toISOString())
      .order("created_at", { ascending: false })
      .limit(HOOKS_EACH)
  );
  const posted = posts.filter((p) => new Date(p.posted_at).getTime() >= since.getTime()).map(hookOf).filter(Boolean);
  return [...new Set([...ideas.map((i) => i.hook).filter(Boolean), ...posted.slice(0, HOOKS_EACH)])];
}

/** Ideas a proposing or open Trial Reel test holds: they stay in the Inbox but nothing else may take them. */
export async function loadHeldIdeaIds(client: Client, userId: string, scope: string): Promise<Set<string>> {
  const q = queries(scope);
  const live = await q.rows("held tests", client.from("content_tests").select("id").eq("user_id", userId).in("status", ["proposing", "open"]));
  if (live.length === 0) return new Set();
  const held = await q.rows("held ideas", client.from("content_test_versions").select("idea_id").eq("user_id", userId).in("test_id", live.map((t) => t.id)));
  return new Set(held.flatMap((v) => v.idea_id ?? []));
}
