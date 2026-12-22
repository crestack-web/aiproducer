/**
 * Daily caps for paid-provider features that sit outside the beat quota /
 * credit system (add-instrument, build-around-vocal, AI choir).
 *
 * These endpoints previously had no quota, credits, or daily limit at all:
 * any free account could loop them and burn provider spend. Attempts are
 * counted from music_generation_jobs rows (all statuses, so failed-but-billed
 * attempts count too) over a rolling 24h window. Callers must insert their
 * job row BEFORE submitting to the provider so the attempt is recorded even
 * if submission crashes. Fails closed: if the count cannot be read, the
 * paid call does not happen.
 */
import type { createServiceClient } from "@/lib/supabase/service";

type Service = ReturnType<typeof createServiceClient>;

function capFromEnv(name: string, fallback: number): number {
  const n = Math.floor(Number(process.env[name]));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export type ProviderCapResult =
  | { ok: true; used: number; cap: number }
  | { ok: false; status: number; error: string; used?: number; cap: number };

export async function assertDailyProviderCap(
  service: Service,
  opts: { userId: string; kind: string; envName: string; defaultCap: number; label: string }
): Promise<ProviderCapResult> {
  const cap = capFromEnv(opts.envName, opts.defaultCap);
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { count, error } = await service
    .from("music_generation_jobs")
    .select("id", { count: "exact", head: true })
    .eq("user_id", opts.userId)
    .eq("kind", opts.kind)
    .gte("created_at", since);
  if (error) {
    console.error("[provider-spend-guard] count failed", opts.kind, error.message);
    return {
      ok: false,
      status: 503,
      error: `${opts.label} is temporarily unavailable. Please try again shortly.`,
      cap,
    };
  }
  const used = count || 0;
  if (used >= cap) {
    return {
      ok: false,
      status: 429,
      error: `Daily limit reached for ${opts.label} (${cap} per day). Please try again tomorrow.`,
      used,
      cap,
    };
  }
  return { ok: true, used, cap };
}
