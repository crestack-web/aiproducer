import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { safeNextPath } from "@/lib/return-path";

type CookieToSet = {
  name: string;
  value: string;
  options?: Record<string, unknown>;
};

// Supabase PKCE auth codes are UUIDs.
const AUTH_CODE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function middleware(request: NextRequest) {
  // Safety net: if Supabase falls back to the Site URL (e.g. the callback URL is
  // missing from Auth > URL Configuration > Redirect URLs), the OAuth / magic-link
  // ?code= lands on "/" or another page where nothing exchanges it, and the user
  // ends up on the welcome page logged out. Forward it to /auth/callback instead.
  const pathname = request.nextUrl.pathname;
  const authCode = request.nextUrl.searchParams.get("code");
  if (
    authCode &&
    AUTH_CODE_PATTERN.test(authCode) &&
    !pathname.startsWith("/auth/callback") &&
    !pathname.startsWith("/api/")
  ) {
    const forward = request.nextUrl.clone();
    forward.pathname = "/auth/callback";
    forward.search = "";
    forward.searchParams.set("code", authCode);
    const next = request.nextUrl.searchParams.get("next");
    if (next) {
      forward.searchParams.set("next", safeNextPath(next));
    }
    return NextResponse.redirect(forward);
  }

  let supabaseResponse = NextResponse.next({ request });

  const url = (
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_PROJECT_URL ||
    ""
  ).trim();
  const keyCandidates = [
    process.env.SUPABASE_ANON_KEY,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    process.env.SUPABASE_PUBLISHABLE_KEY,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    process.env.SUPABASE_KEY,
  ]
    .map((v) => (v || "").trim())
    .filter(Boolean);
  const key =
    keyCandidates.find((k) => k.startsWith("eyJ")) || keyCandidates[0] || "";
  if (!url || !key) return supabaseResponse;

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: CookieToSet[]) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        supabaseResponse = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, options)
        );
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const path = request.nextUrl.pathname;
  const isAuthPage = path.startsWith("/auth");
  const isOnboarding = path.startsWith("/onboarding");
  const isProtected =
    path.startsWith("/app") ||
    path.startsWith("/onboarding") ||
    path.startsWith("/api/projects") ||
    path.startsWith("/api/recording-tasks") ||
    path.startsWith("/api/jobs");

  if (path === "/" || path.startsWith("/welcome")) {
    return supabaseResponse;
  }

  if (isProtected && !user && !path.startsWith("/api/")) {
    const redirect = request.nextUrl.clone();
    redirect.pathname = "/auth";
    // Preserve the full deep link incl. query (session invite ?token=…);
    // pathname-only dropped it and logged-out invitees landed token-less.
    const next = safeNextPath(`${path}${request.nextUrl.search}`);
    redirect.search = "";
    redirect.searchParams.set("mode", "login");
    redirect.searchParams.set("next", next);
    return NextResponse.redirect(redirect);
  }

  // Never intercept /auth/callback — it must run code exchange with the OAuth ?code=
  if (isAuthPage && user && !path.startsWith("/auth/callback")) {
    const next = safeNextPath(request.nextUrl.searchParams.get("next"));
    const redirect = new URL(next, request.nextUrl.origin);
    return NextResponse.redirect(redirect);
  }

  if (isOnboarding && !user) {
    const redirect = request.nextUrl.clone();
    redirect.pathname = "/auth";
    const next = safeNextPath(request.nextUrl.searchParams.get("next"), "/onboarding");
    redirect.search = "";
    redirect.searchParams.set("mode", "signup");
    redirect.searchParams.set("next", next);
    return NextResponse.redirect(redirect);
  }

  // Onboarding is one-time: completed → leave /onboarding; incomplete → enter from /app once
  if (user && (isOnboarding || path.startsWith("/app"))) {
    try {
      const { data: profile } = await supabase
        .from("profiles")
        .select("onboarding_completed_at")
        .eq("id", user.id)
        .maybeSingle();
      const done = Boolean(
        profile &&
          (profile as { onboarding_completed_at?: string | null }).onboarding_completed_at
      );
      if (isOnboarding && done) {
        const next = safeNextPath(request.nextUrl.searchParams.get("next"));
        return NextResponse.redirect(new URL(next, request.nextUrl.origin));
      }
      // Only force onboarding on top-level /app (not deep studio/console/admin links)
      if (path === "/app" && !done) {
        const redirect = request.nextUrl.clone();
        redirect.pathname = "/onboarding";
        redirect.search = "";
        const next = safeNextPath(`/app${request.nextUrl.search}`);
        if (next !== "/app") redirect.searchParams.set("next", next);
        return NextResponse.redirect(redirect);
      }
    } catch {
      /* fail open */
    }
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|html)$).*)",
  ],
};
