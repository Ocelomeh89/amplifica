import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { safeNextPath } from "./safe-next";
import { supabaseAnonKey, supabaseUrl } from "./env";

/**
 * Safety net for the magic-link / OAuth code exchange. Supabase can land an
 * auth `code` (or an `error`) on a route other than /auth/callback — most
 * commonly when it falls back to the Site URL because the redirect target
 * wasn't allow-listed. Without this, the code is never exchanged and the
 * visitor is stranded on a logged-out page (e.g. the home screen). Forward
 * it to /auth/callback so the session actually gets established.
 */
function strandedAuthUrl(request: NextRequest): URL | null {
  const { pathname, searchParams } = request.nextUrl;
  if (pathname === "/auth/callback") return null;
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  if (code || tokenHash) {
    const forwarded = { code, token_hash: tokenHash, type: tokenHash && searchParams.get("type"), next: safeNextPath(searchParams.get("next")) };
    return withParams(new URL("/auth/callback", request.url), forwarded);
  }
  const error = searchParams.get("error_description") ?? searchParams.get("error");
  return error ? withParams(new URL("/login", request.url), { error }) : null;
}

function withParams(url: URL, params: Record<string, string | null | undefined>): URL {
  for (const [name, value] of Object.entries(params)) if (value) url.searchParams.set(name, value);
  return url;
}

// Intentionally public (lead-gen surfaces). They skip the auth round-trip entirely; session refresh
// happens on any other route, so logged-in visitors lose nothing.
const PUBLIC = ["/calculator", "/quiz", "/webinar"];
const PROTECTED = ["/dashboard", "/amplicons", "/loc", "/projections", "/settings"];
const isUnder = (prefixes: string[], pathname: string) => prefixes.some((p) => pathname.startsWith(p));

export async function updateSession(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const stranded = strandedAuthUrl(request);
  if (stranded) return NextResponse.redirect(stranded);
  if (isUnder(PUBLIC, pathname)) return NextResponse.next({ request });

  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    supabaseUrl(),
    supabaseAnonKey(),
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const { data: { user } } = await supabase.auth.getUser();

  if (!user && isUnder(PROTECTED, pathname)) return NextResponse.redirect(new URL("/login", request.url));

  return response;
}
