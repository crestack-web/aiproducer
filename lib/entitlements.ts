/**
 * Commercial access — download / license unlock.
 * Preview & in-app listening stay free; export needs plan, paid session, or allowlisted account.
 */
import { createServiceClient } from "@/lib/supabase/service";
import { grantedPlanForEmail } from "@/lib/subscription-grants";

export type CommercialAccess = {
  ok: boolean;
  reason?: "login" | "payment_required";
  source?: "project_unlock" | "subscription" | "admin" | "allowlist";
  message?: string;
};

/** Always-free download accounts (owner / internal). Comma-separated env AP_FREE_DOWNLOAD_EMAILS extends this. */
const BUILTIN_FREE_DOWNLOAD_EMAILS = ["crestack@gmail.com"];

function freeDownloadEmails(): Set<string> {
  const set = new Set(BUILTIN_FREE_DOWNLOAD_EMAILS.map((e) => e.trim().toLowerCase()).filter(Boolean));
  const extra = (process.env.AP_FREE_DOWNLOAD_EMAILS || "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  for (const e of extra) set.add(e);
  return set;
}

async function resolveUserEmail(userId: string): Promise<string | null> {
  const service = createServiceClient();
  try {
    const { data, error } = await service.auth.admin.getUserById(userId);
    if (!error && data?.user?.email) return String(data.user.email).trim().toLowerCase();
  } catch {
    /* ignore */
  }
  try {
    const { data: profile } = await service
      .from("profiles")
      .select("email, metadata")
      .eq("id", userId)
      .maybeSingle();
    if (profile && typeof (profile as { email?: string }).email === "string") {
      return String((profile as { email: string }).email).trim().toLowerCase();
    }
    const meta = ((profile as { metadata?: Record<string, unknown> } | null)?.metadata ||
      {}) as Record<string, unknown>;
    if (typeof meta.email === "string") return String(meta.email).trim().toLowerCase();
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Full commercial license path. Pricing rule:
 * - No credit pack: $4.99 one-time per song (session_paid / download_unlocked).
 * - Credit pack holders: 250 AP Credits per song via /unlock-with-credits (also sets download_unlocked).
 * - Allowlisted / comped accounts: always open.
 * Owning a pack does NOT unlock every song; each song is unlocked once.
 * scope "beat": a $0.50 beat-only purchase unlocks the beat file, never the full song.
 */
export async function assertCommercialDownloadAccess(
  userId: string,
  projectId: string,
  opts?: { email?: string | null; scope?: "song" | "beat" }
): Promise<CommercialAccess> {
  const service = createServiceClient();
  const scope = opts?.scope || "song";

  const email =
    (opts?.email && String(opts.email).trim().toLowerCase()) ||
    (await resolveUserEmail(userId));
  if (email && freeDownloadEmails().has(email)) {
    return { ok: true, source: "allowlist" };
  }
  // Hard-granted plan (comped accounts)
  if (email && grantedPlanForEmail(email)) {
    return { ok: true, source: "subscription" };
  }

  const { data: project } = await service
    .from("projects")
    .select("id, user_id, metadata")
    .eq("id", projectId)
    .maybeSingle();

  if (!project || project.user_id !== userId) {
    return { ok: false, reason: "login", message: "Project not found." };
  }

  const meta = (project.metadata || {}) as Record<string, unknown>;
  if (meta.download_unlocked === true || meta.session_paid === true) {
    return { ok: true, source: "project_unlock" };
  }
  if (scope === "beat" && meta.beat_download_unlocked === true) {
    return { ok: true, source: "project_unlock" };
  }

  return {
    ok: false,
    reason: "payment_required",
    message: "Unlock this song to download: 250 AP Credits, or $4.99 one-time.",
  };
}
