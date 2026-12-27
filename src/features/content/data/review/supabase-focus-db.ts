import { isSkipped } from "@/features/content/engine/focus";
import { queries, type Client } from "../db";
import type { FocusDb } from "./focus";

const COLUMNS = "id, kind, dimension, value, won, lost, flat, total, source, review_week, starts_on, ends_on, lifted_at, protected_until";

/** The review lists in Postgres. Every query filters by the owner: the cron and the routine use the admin client. */
export function supabaseFocusDb(client: Client, userId: string): FocusDb {
  const q = queries("focus");
  const table = () => client.from("content_focus");
  return {
    rows: () => q.rows("rows", table().select(COLUMNS).eq("user_id", userId).order("starts_on")),
    insert: (rows) => q.run("insert", table().insert(rows.map((r) => ({ ...r, user_id: userId })))),
    update: (id, patch) => q.run("update", table().update(patch).eq("id", id).eq("user_id", userId)),
    remove: (ids) => q.run("remove", table().delete().in("id", ids).eq("user_id", userId)),
    async restartInboxClock({ dimension, value, at, stillSkipped }) {
      const waiting = await q.rows(
        "clock read",
        client.from("content_ideas").select("id, hook_type, topic, inbox_since").eq("user_id", userId).eq("status", "inbox").eq("format", "reel").eq(dimension, value)
      );
      const ids = waiting.filter((i) => (i.inbox_since === null || i.inbox_since < at) && !isSkipped(stillSkipped, i)).map((i) => i.id);
      if (ids.length > 0) await q.run("clock write", client.from("content_ideas").update({ inbox_since: at }).in("id", ids).eq("user_id", userId));
      return ids.length;
    },
  };
}
