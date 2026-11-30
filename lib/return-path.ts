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
