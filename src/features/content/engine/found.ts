import { isIP } from "node:net";

// Rules for content Miguel finds and pastes in. Pure; the network and the
// database live in data/.

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // Vercel caps request bodies at 4.5 MB
export const MIN_TEXT_CHARS = 200;
export const MAX_TEXT_CHARS = 200_000;

const TRACKING_PARAM = /^(utm_|fbclid$|gclid$|igsh$|igshid$|si$|mc_)/i;

function isPrivateV4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/** The 8 groups of an IPv6 address, or null when it cannot be read. The URL parser writes every form (dotted quads included) as hex. */
function ipv6Groups(ip: string): number[] | null {
  if (!URL.canParse(`http://[${ip}]`)) return null;
  const [head = "", tail = ""] = new URL(`http://[${ip}]`).hostname.slice(1, -1).split("::");
  const parse = (part: string) => (part === "" ? [] : part.split(":").map((h) => parseInt(h, 16)));
  const [before, after] = [parse(head), parse(tail)];
  return [...before, ...Array<number>(8 - before.length - after.length).fill(0), ...after];
}

/** Address blocks whose groups start with `prefix` and carry an IPv4 address at group `at`. */
const EMBEDS_V4 = [
  { prefix: [0, 0, 0, 0, 0, 0xffff], at: 6 }, // ::ffff:0:0/96, IPv4-mapped
  { prefix: [0, 0, 0, 0, 0, 0], at: 6 }, // ::/96, IPv4-compatible; holds :: and ::1 too
  { prefix: [0x64, 0xff9b, 0, 0, 0, 0], at: 6 }, // 64:ff9b::/96, IPv4/IPv6 translation
  { prefix: [0x2002], at: 1 }, // 2002::/16, 6to4
];

/** True for loopback, private, link-local, CGNAT, multicast, and unspecified addresses. */
export function isPrivateIp(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return isPrivateV4(ip);
  if (kind !== 6) return false;
  const groups = ipv6Groups(ip);
  if (!groups) return true; // Fail closed on parse error
  const [first = 0] = groups;
  const embeds = EMBEDS_V4.find(({ prefix }) => prefix.every((g, i) => groups[i] === g));
  if (embeds) return isPrivateV4(groups.slice(embeds.at, embeds.at + 2).flatMap((g) => [g >> 8, g & 255]).join("."));
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80; // fc00::/7 unique local, fe80::/10 link-local
}

export type UrlResult = { ok: true; url: string } | { ok: false; error: string };

const isPrivateHost = (host: string): boolean =>
  host === "localhost" || [".localhost", ".local", ".internal"].some((end) => host.endsWith(end)) || isPrivateIp(host.replace(/^\[|\]$/g, ""));

/** One canonical form per page, or the reason it can't be read. */
export function normalizeUrl(input: string): UrlResult {
  const raw = input.trim();
  if (!raw) return { ok: false, error: "Paste a URL or choose a file." };
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { ok: false, error: "That doesn't look like a URL." };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, error: "Only http and https links can be read." };
  }
  if (u.username || u.password) return { ok: false, error: "Links with a login in them are not accepted." };
  const host = u.hostname.toLowerCase().replace(/\.+$/, "");
  if (isPrivateHost(host)) return { ok: false, error: "That address is private and can't be read." };
  u.hash = "";
  for (const key of Array.from(u.searchParams.keys())) {
    if (TRACKING_PARAM.test(key)) u.searchParams.delete(key);
  }
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, "") || "/";
  const url = u.toString();
  if (url.length > 2000) return { ok: false, error: "That link is too long to save (over 2,000 characters)." };
  return { ok: true, url };
}

export type TextResult = { ok: true; text: string } | { ok: false; error: string };

export function checkText(raw: string, min = MIN_TEXT_CHARS): TextResult {
  const text = raw.replace(/[ \t]+\n/g, "\n").trim();
  if (text.length < min) {
    return {
      ok: false,
      error: `Only ${text.length} characters of readable text came back; need at least ${min}. Paste the text into a .txt file instead, or add it to the note.`,
    };
  }
  return { ok: true, text: text.slice(0, MAX_TEXT_CHARS) };
}

export type FileKind = "pdf" | "text";

export function fileKind(name: string): FileKind | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (name.indexOf(".") === -1) return null;
  if (ext === "pdf") return "pdf";
  if (ext === "txt" || ext === "md" || ext === "markdown") return "text";
  return null;
}

export function safeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80) || "file";
}

// Lives in angle.ts so client components can use it without pulling in this
// file's node:net import.
export { foundBadge } from "./angle";
