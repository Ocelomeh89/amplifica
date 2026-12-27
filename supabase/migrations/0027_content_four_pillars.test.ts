import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PILLAR_SLUGS, PILLAR_TOPICS } from "@/features/content/engine/brand";
import { LEGACY_MESSAGES } from "@/features/content/engine/tags";

const read = (f: string) => readFileSync(`supabase/migrations/${f}`, "utf8");

describe("0027_content_four_pillars.sql", () => {
  const sql = read("0027_content_four_pillars.sql");
  const listAfter = (marker: string) => {
    const m = sql.slice(sql.indexOf(marker)).match(/check \(\w+ in \(([^)]*)\)/);
    return (m?.[1] ?? "").split(",").map((s) => s.trim().replace(/^'|'$/g, "")).sort();
  };

  it("post message allows the pillars, none, blank and every legacy value", () => {
    expect(listAfter("add constraint content_posts_message_check")).toEqual(["", "none", ...PILLAR_SLUGS, ...LEGACY_MESSAGES].sort());
  });

  it("topics allow exactly the current pillars", () => {
    expect(listAfter("add constraint content_topics_pillar_check")).toEqual([...PILLAR_SLUGS].sort());
  });

  it("every PILLAR_TOPICS slug ends up under its pillar", () => {
    const seeded = new Map([...`${read("0021_content_weekly_review.sql")}\n${sql}`.matchAll(/\('([a-z0-9-]+)', '(?:[^']|'')*', '([a-z0-9-]+)'\)/g)].map((m) => [m[1], m[2]]));
    const moved = new Map<string, string>();
    for (const m of sql.matchAll(/set pillar = '([a-z0-9-]+)'\s+where slug (?:in \(([^)]*)\)|= '([a-z0-9-]+)')/g)) {
      for (const s of (m[2] ?? m[3]).split(",")) moved.set(s.trim().replace(/'/g, ""), m[1]);
    }
    const homes = new Map([...sql.matchAll(/when '([a-z0-9-]+)' then '([a-z0-9-]+)'/g)].map((m) => [m[1], m[2]]));
    for (const [pillar, topics] of Object.entries(PILLAR_TOPICS)) {
      for (const { slug } of topics) {
        const from = seeded.get(slug) ?? "missing";
        expect([slug, moved.get(slug) ?? homes.get(from) ?? from]).toEqual([slug, pillar]);
      }
    }
  });
});
