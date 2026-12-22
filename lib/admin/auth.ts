/**
 * Simple admin gate — allowlist of emails via ADMIN_EMAILS env
 * (comma-separated).
 *
 * Deliberately NOT based on profiles.role / profiles.metadata: those rows are
 * user-writable (own-row RLS update + onboarding writes role), so trusting
 * them let any signed-in user promote themselves to admin. Admin identity
 * must come from server-controlled config only.
 */

import { createClient } from "@/lib/supabase/server";

export async function requireAdmin(): Promise<
  | { ok: true; userId: string; email: string }
  | { ok: false; status: number; error: string }
> {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user?.email) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  const email = user.email.trim().toLowerCase();
  const allow = (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  if (allow.includes(email)) {
    return { ok: true, userId: user.id, email };
  }

  return { ok: false, status: 403, error: "Admin access required" };
}
