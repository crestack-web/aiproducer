/**
 * Only allow returning to in-app pages after checkout (prevents open redirects).
 * Accepts paths like /app/console/<id> or /app/studio/<id>; anything else -> null.
 */
export function safeAppReturnPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const p = raw.trim();
  if (!/^\/app(\/[A-Za-z0-9_-]+){0,3}$/.test(p)) return null;
  return p;
}

/**
 * Validate a post-auth `next` destination, preserving its query string
 * (session invites carry ?token=… and were lost when only the pathname was
 * kept). Same-origin only: absolute URLs, protocol-relative //host,
 * backslash tricks (/\host, \\host), control characters, and anything
 * outside the protected /app + /onboarding areas fall back.
 */
export function safeNextPath(raw: unknown, fallback = "/app"): string {
  if (typeof raw !== "string") return fallback;
  // Backslashes and whitespace/control chars are classic redirect smuggling.
  // Check before trimming so trailing-tab tricks cannot slip through.
  if (/[\\\s\u0000-\u001f\u007f]/.test(raw)) return fallback;
  const p = raw;
  if (!p || p.length > 2048) return fallback;
  if (!p.startsWith("/") || p.startsWith("//")) return fallback;
  let url: URL;
  try {
    url = new URL(p, "https://internal.invalid");
  } catch {
    return fallback;
  }
  if (url.origin !== "https://internal.invalid") return fallback;
  const path = url.pathname;
  if (path.startsWith("//")) return fallback;
  const inApp =
    path === "/app" ||
    path.startsWith("/app/") ||
    path === "/onboarding" ||
    path.startsWith("/onboarding/");
  if (!inApp) return fallback;
  return `${path}${url.search}${url.hash}`;
}
