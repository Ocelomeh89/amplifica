import type { Platform } from "./types";

/** Which platform a pasted post URL belongs to, or null when it is none of ours. */
export function platformFromUrl(url: string): Platform | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
  if (host === "instagram.com") return "instagram";
  if (host === "youtube.com" || host === "youtu.be" || host === "m.youtube.com") return "youtube";
  if (host === "x.com" || host === "twitter.com") return "x";
  if (host.endsWith("beehiiv.com") || host === "newsletter.amplificawealth.com") return "beehiiv";
  return null;
}

/**
 * The stable id a metric cron will also see for the same post, so a post
 * logged by hand and one discovered by the cron land on one row.
 */
export function externalIdFromUrl(url: string, platform: Platform): string {
  const u = new URL(url);
  const parts = u.pathname.split("/").filter(Boolean);
  const last = parts[parts.length - 1] ?? "";
  /** The path part after the first of these markers, or the last part. */
  const after = (...markers: string[]) => {
    const i = parts.findIndex((p) => markers.includes(p));
    return (i >= 0 && parts[i + 1]) || last;
  };
  switch (platform) {
    case "instagram":
      return after("reel", "p", "reels");
    case "youtube": {
      const isShortLink = u.hostname.replace(/^www\./, "") === "youtu.be";
      return u.searchParams.get("v") || (isShortLink ? (parts[0] ?? "") : after("shorts", "live", "embed"));
    }
    case "x":
      return after("status");
    case "beehiiv":
      return last;
  }
}
