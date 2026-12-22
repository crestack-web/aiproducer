/**
 * Small in-memory fixed-window rate limiter for auth/email endpoints.
 *
 * Best-effort and PER-INSTANCE: on serverless each warm instance has its own
 * counters, so effective limits scale with instance count and reset on cold
 * start. That still blunts single-source email spam/enumeration loops, which
 * is the abuse seen here; a shared store (Upstash/Redis/Postgres) or a
 * captcha (Turnstile) is the durable upgrade if abuse persists.
 */
import { NextResponse } from "next/server";

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;

function prune(now: number) {
  if (buckets.size <= MAX_BUCKETS) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  // Still oversized (active flood): drop oldest-inserted entries.
  while (buckets.size > MAX_BUCKETS) {
    const first = buckets.keys().next().value;
    if (first == null) break;
    buckets.delete(first);
  }
}

export type RateLimitResult = { ok: boolean; retryAfterSec: number };

/** Count one hit against `key`; ok=false once `limit` hits in the window. */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number
): RateLimitResult {
  const now = Date.now();
  prune(now);
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfterSec: 0 };
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
  }
  return { ok: true, retryAfterSec: 0 };
}

/**
 * Client IP for rate-limit keys. Behind Vercel/proxies x-forwarded-for is set
 * by the platform; the first entry is the original client. Direct-to-origin
 * deployments could spoof it — another reason this limiter is best-effort.
 */
export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  return (req.headers.get("x-real-ip") || "unknown").trim().slice(0, 64) || "unknown";
}

/**
 * Apply per-IP and per-email limits for an auth action. Returns a 429
 * response when limited, or null when the request may proceed. Callers that
 * must not reveal account existence should instead check `ok` themselves and
 * return their generic success response without sending mail.
 */
export function authRateLimit(
  req: Request,
  action: string,
  email: string,
  opts: { ipLimit: number; emailLimit: number; windowMs?: number }
): { limited: boolean; retryAfterSec: number } {
  const windowMs = opts.windowMs ?? 60 * 60 * 1000;
  const ip = checkRateLimit(`${action}:ip:${clientIp(req)}`, opts.ipLimit, windowMs);
  const byEmail = checkRateLimit(
    `${action}:email:${email.trim().toLowerCase()}`,
    opts.emailLimit,
    windowMs
  );
  const limited = !ip.ok || !byEmail.ok;
  return {
    limited,
    retryAfterSec: Math.max(ip.retryAfterSec, byEmail.retryAfterSec),
  };
}

export function rateLimitedResponse(retryAfterSec: number): NextResponse {
  return NextResponse.json(
    { error: "Too many attempts. Please wait a bit and try again." },
    { status: 429, headers: { "Retry-After": String(retryAfterSec || 60) } }
  );
}
