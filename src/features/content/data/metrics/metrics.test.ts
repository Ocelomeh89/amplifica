import { describe, expect, it, vi } from "vitest";
import { runMetricsCron, storePull, type MetricsDb } from "./metrics";
import type { Pull, PulledPost } from "../pulls/types";

const post: PulledPost = {
  platform: "instagram",
  account: "me",
  external_id: "Ddh0MkWxvTI",
  url: "https://www.instagram.com/reel/Ddh0MkWxvTI/",
  format: "reel",
  media_type: "reel",
  thumbnail_url: "https://t/1.jpg",
  posted_at: "2026-09-21T00:00:00.000Z",
  caption: "I was offered a new job.",
  metrics: { reach: 384, saves: 2 },
  comments: [{ external_id: "17908579638504125", author: "karipesch", text: "Congrats!!", occurred_at: "2026-09-21T12:55:02.000Z" }],
};

function fakeDb() {
  const calls: Record<string, unknown[]> = { upsertPosts: [], insertSnapshots: [], upsertComments: [], updatePostMedia: [] };
  const db: MetricsDb = {
    async upsertPosts(rows) {
      calls.upsertPosts.push(rows);
      return rows.map((r, i) => ({ id: `post-${i}`, platform: r.platform, external_id: r.external_id }));
    },
    async updatePostMedia(rows) {
      calls.updatePostMedia.push(rows);
      return rows.length;
    },
    async insertSnapshots(rows) {
      calls.insertSnapshots.push(rows);
      return rows.length;
    },
    async upsertComments(rows) {
      calls.upsertComments.push(rows);
      return rows.length;
    },
  };
  return { db, calls };
}

describe("storePull", () => {
  it("never blanks a stored value: a post with only one field gets only that field", async () => {
    const { db, calls } = fakeDb();
    const thumbOnly: PulledPost = { ...post, external_id: "t", account: "", media_type: "", thumbnail_url: "https://t/9.jpg" };
    const typeOnly: PulledPost = { ...post, external_id: "m", account: "", media_type: "carousel", thumbnail_url: "" };
    await storePull(db, "user-1", { posts: [thumbOnly, typeOnly], errors: [] }, "2026-09-22T10:00:00.000Z");
    expect(calls.updatePostMedia[0]).toEqual([
      { id: "post-0", thumbnail_url: "https://t/9.jpg" },
      { id: "post-1", media_type: "carousel" },
    ]);
  });

  it("refreshes media fields only for posts that have them, with only the account and those two columns", async () => {
    const { db, calls } = fakeDb();
    const bare: PulledPost = { ...post, external_id: "bare", account: "", media_type: "", thumbnail_url: "" };
    await storePull(db, "user-1", { posts: [post, bare], errors: [] }, "2026-09-22T10:00:00.000Z");
    expect(calls.updatePostMedia[0]).toEqual([{ id: "post-0", account: "me", media_type: "reel", thumbnail_url: "https://t/1.jpg" }]);
  });

  it("writes posts, one snapshot per post, and comments as sources keyed to the post", async () => {
    const { db, calls } = fakeDb();
    const out = await storePull(db, "user-1", { posts: [post], errors: [] }, "2026-09-22T10:00:00.000Z");
    expect(out).toEqual({ posts: 1, snapshots: 1, comments: 1, media: 1 });
    expect(calls.upsertPosts[0]).toEqual([
      { user_id: "user-1", platform: "instagram", account: "me", external_id: "Ddh0MkWxvTI", url: post.url, format: "reel", posted_at: post.posted_at, caption: post.caption },
    ]);
    expect(calls.insertSnapshots[0]).toEqual([{ user_id: "user-1", post_id: "post-0", captured_at: "2026-09-22T10:00:00.000Z", metrics: { reach: 384, saves: 2 } }]);
    expect(calls.upsertComments[0]).toEqual([
      {
        user_id: "user-1",
        kind: "comment",
        external_id: "instagram:17908579638504125",
        title: "karipesch: Congrats!!",
        url: post.url,
        occurred_at: "2026-09-21T12:55:02.000Z",
        status: "allowed",
        meta: { post_id: "post-0", platform: "instagram", author: "karipesch", text: "Congrats!!", replied: false },
      },
    ]);
  });

  it("skips a snapshot for a post the db did not return an id for", async () => {
    const { db } = fakeDb();
    db.upsertPosts = async () => [];
    const out = await storePull(db, "u", { posts: [post], errors: [] }, "2026-09-22T10:00:00.000Z");
    expect(out).toEqual({ posts: 0, snapshots: 0, comments: 0, media: 0 });
  });

  it("does nothing on an empty pull", async () => {
    const { db, calls } = fakeDb();
    await storePull(db, "u", { posts: [], errors: [] }, "2026-09-22T10:00:00.000Z");
    expect(calls.upsertPosts).toEqual([]);
  });
});

describe("runMetricsCron", () => {
  it("runs every pull, isolates a throwing one, and reports per platform", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { db } = fakeDb();
    const ok: Pull = { posts: [post], errors: ["instagram: insights x: boom"] };
    const report = await runMetricsCron({
      db,
      userId: "u",
      now: new Date("2026-09-22T10:00:00.000Z"),
      pulls: {
        instagram: async () => ok,
        youtube: async () => { throw new Error("quota"); },
        beehiiv: async () => ({ posts: [], errors: [] }),
      },
    });
    expect(report.ok).toBe(true);
    expect(report.platforms.instagram).toEqual({ posts: 1, snapshots: 1, comments: 1, media: 1, errors: ["instagram: insights x: boom"] });
    expect(report.platforms.youtube).toEqual({ posts: 0, snapshots: 0, comments: 0, media: 0, errors: ["youtube: quota"] });
    expect(report.platforms.beehiiv).toEqual({ posts: 0, snapshots: 0, comments: 0, media: 0, errors: [] });
  });

  it("is not ok when every pull failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { db } = fakeDb();
    const boom = async () => { throw new Error("x"); };
    const report = await runMetricsCron({ db, userId: "u", now: new Date(), pulls: { instagram: boom, youtube: boom, beehiiv: boom } });
    expect(report.ok).toBe(false);
  });

  it("is not ok when a pull returns zero posts and at least one error (a dead credential)", async () => {
    const { db } = fakeDb();
    const report = await runMetricsCron({
      db,
      userId: "u",
      now: new Date("2026-09-22T10:00:00.000Z"),
      pulls: { youtube: async () => ({ posts: [], errors: ["youtube: YOUTUBE_API_KEY not set"] }) },
    });
    expect(report.ok).toBe(false);
    expect(report.platforms.youtube).toEqual({ posts: 0, snapshots: 0, comments: 0, media: 0, errors: ["youtube: YOUTUBE_API_KEY not set"] });
  });

  it("is ok when a pull returns a post alongside a per-item error", async () => {
    const { db } = fakeDb();
    const report = await runMetricsCron({
      db,
      userId: "u",
      now: new Date("2026-09-22T10:00:00.000Z"),
      pulls: { instagram: async () => ({ posts: [post], errors: ["instagram: comments x: disabled"] }) },
    });
    expect(report.ok).toBe(true);
  });

  it("accepts a partial set of pulls, e.g. a manual ?platform= run", async () => {
    const { db } = fakeDb();
    const report = await runMetricsCron({
      db,
      userId: "u",
      now: new Date("2026-09-22T10:00:00.000Z"),
      pulls: { beehiiv: async () => ({ posts: [], errors: [] }) },
    });
    expect(report.ok).toBe(true);
    expect(Object.keys(report.platforms)).toEqual(["beehiiv"]);
  });
});
