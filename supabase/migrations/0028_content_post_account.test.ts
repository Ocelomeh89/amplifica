import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

describe("0028_content_post_account.sql", () => {
  const sql = readFileSync("supabase/migrations/0028_content_post_account.sql", "utf8");
  it("only adds columns with a default, so the code live before it keeps working", () => {
    expect(sql.match(/add column account text not null default ''/g)).toHaveLength(2);
    expect(sql).not.toMatch(/\bdrop\b/i);
  });
  it("labels only Instagram posts with the account they came from", () => {
    expect(sql).toContain("update public.content_posts set account = 'amplificawealth' where platform = 'instagram';");
  });
});
