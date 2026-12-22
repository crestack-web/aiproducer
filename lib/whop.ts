/**
 * Whop payments helpers. Amounts are in USD major units (e.g. 4.99).
 * Env: WHOP_API_KEY (or whop_api_key). Optional: WHOP_ACCOUNT_ID (biz_...), WHOP_API_BASE.
 */
import { PLANS, SESSION_PRICE_USD, type PlanId, type BillingInterval } from "@/lib/plans";
import { createServiceClient } from "@/lib/supabase/server";
import { fulfillCreditPackagePurchase, spendCredits } from "@/lib/credits/wallet";
import { SONG_PATH_CREDITS } from "@/lib/credits/catalog";

const API = (process.env.WHOP_API_BASE || "https://api.whop.com/api/v1").replace(/\/$/, "");

export function whopKey(): string | null {
  return (process.env.WHOP_API_KEY || process.env.whop_api_key || "").trim() || null;
}

/** Whop charges in USD for every buyer. */
export function resolveChargeCurrency(_req?: Request): string {
  return "USD";
}

export function usdToChargeMajor(usd: number, _currency?: string): number {
  return Math.round(usd * 100) / 100;
}

export function planChargeUsd(plan: PlanId, interval: BillingInterval): number {
  const def = PLANS.find((p) => p.id === plan);
  if (!def) return SESSION_PRICE_USD;
  if (plan === "session") return def.priceUsd;
  if (interval === "year" && def.priceUsdYear) return def.priceUsdYear;
  return def.priceUsd;
}

async function whop<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const key = whopKey();
  if (!key) throw new Error("WHOP_API_KEY is not set");
  const res = await fetch(`${API}${path}`, {
    method: init.method || "GET",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    cache: "no-store",
  });
  const text = await res.text();
  if (!res.ok) {
    console.error(`[whop] ${path} failed [${res.status}]: ${text.slice(0, 500)}`);
    throw new Error(`Whop request failed (${res.status})`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

export async function whopCreateCheckout(opts: {
  amountUsd: number;
  title: string;
  redirectUrl: string;
  metadata: Record<string, unknown>;
}): Promise<{ id: string; purchaseUrl: string; variantId: string | null }> {
  const accountId = process.env.WHOP_ACCOUNT_ID?.trim() || undefined;
  const cfg = await whop<{
    id: string;
    purchase_url?: string | null;
    variant?: { id?: string } | null;
    plan?: { id?: string } | null;
    variant_id?: string | null;
  }>("/checkout_configurations", {
    method: "POST",
    body: {
      ...(accountId ? { account_id: accountId } : {}),
      mode: "payment",
      redirect_url: opts.redirectUrl,
      metadata: opts.metadata,
      variant: {
        ...(accountId ? { account_id: accountId } : {}),
        billing_type: "one_time",
        currency: "usd",
        initial_price: Math.round(opts.amountUsd * 100) / 100,
        title: opts.title.slice(0, 60),
        visibility: "hidden",
        force_create_new_plan: true,
      },
    },
  });
  if (!cfg.purchase_url) throw new Error("Whop did not return a checkout link");
  return {
    id: cfg.id,
    purchaseUrl: cfg.purchase_url,
    variantId: cfg.variant?.id || cfg.plan?.id || cfg.variant_id || null,
  };
}

export type WhopPayment = {
  id: string;
  status: string;
  paid_at?: string | null;
  metadata?: Record<string, unknown> | null;
  checkout_configuration_id?: string | null;
  total?: { amount?: string } | null;
};

export async function whopGetPayment(id: string): Promise<WhopPayment> {
  return whop<WhopPayment>(`/payments/${encodeURIComponent(id)}`);
}

/** Find a paid payment for a checkout we created (used when the redirect has no payment id). */
export async function whopFindPaidPayment(variantId: string): Promise<WhopPayment | null> {
  const q = new URLSearchParams({ variant_id: variantId, status: "paid", first: "5" });
  const accountId = process.env.WHOP_ACCOUNT_ID?.trim();
  if (accountId) q.set("account_id", accountId);
  const res = await whop<{ data?: WhopPayment[] }>(`/payments?${q}`);
  return res.data?.find((p) => p.status === "paid") || null;
}

/**
 * Apply a payment that was read back from Whop (never from a webhook body).
 * Returns where to send the buyer.
 */
export async function fulfillWhopPayment(
  payment: WhopPayment,
  hint: { projectId?: string | null } = {}
): Promise<{
  ok: boolean;
  projectId?: string;
  beat?: boolean;
  /** Purchased plan id, e.g. session / creator / band / pro / beat. */
  plan?: string;
  /** Amount actually paid, in USD major units. */
  amountUsd?: number;
  reason?: string;
}> {
  const metaIn = (payment.metadata || {}) as Record<string, unknown>;
  // Fail closed on binding: fulfillment requires the server-created checkout
  // metadata (project + user + plan + amount) read back from Whop. A caller
  // hint alone must never unlock a project, and a missing field is a reject,
  // not a default. (Previously plan defaulted to "session", amount/mismatch
  // checks only fired when several fields were all present, and the hinted
  // project could be unlocked by an unrelated paid payment.)
  const projectId = String(metaIn.project_id || "");
  if (!projectId) return { ok: false, reason: "no_project" };
  if (hint.projectId && hint.projectId !== projectId) {
    return { ok: false, projectId, reason: "mismatch" };
  }
  if (payment.status !== "paid") return { ok: false, projectId, reason: "not_paid" };

  const plan = String(metaIn.plan || "");
  if (!["session", "creator", "band", "pro", "beat"].includes(plan)) {
    return { ok: false, projectId, reason: "unknown_plan" };
  }
  const expected = Number(metaIn.amount_usd);
  const paidTotal = Number(payment.total?.amount);
  if (!Number.isFinite(expected) || expected <= 0) {
    return { ok: false, projectId, reason: "missing_amount" };
  }
  if (!Number.isFinite(paidTotal) || paidTotal + 0.001 < expected) {
    return { ok: false, projectId, reason: "underpaid" };
  }
  const amountUsd = paidTotal;

  const service = createServiceClient();
  const { data: project } = await service
    .from("projects")
    .select("id, user_id, metadata")
    .eq("id", projectId)
    .maybeSingle();
  if (!project) return { ok: false, projectId, reason: "project_missing" };

  // The checkout was created for a specific user; it must own this project.
  if (!metaIn.user_id || String(metaIn.user_id) !== String(project.user_id)) {
    return { ok: false, projectId, reason: "user_mismatch" };
  }

  const meta = { ...((project.metadata || {}) as Record<string, unknown>) };
  const pending = (meta.whop_pending || {}) as Record<string, unknown>;
  // If a checkout is pending for this project, the payment must be that one:
  // same reference, and same checkout configuration when Whop reports it.
  if (pending.reference && metaIn.reference !== pending.reference) {
    return { ok: false, projectId, reason: "mismatch" };
  }
  if (
    pending.checkout_id &&
    payment.checkout_configuration_id &&
    pending.checkout_id !== payment.checkout_configuration_id
  ) {
    return { ok: false, projectId, reason: "mismatch" };
  }
  const pendingAmount = Number(pending.amount_usd);
  if (Number.isFinite(pendingAmount) && pendingAmount > 0 && paidTotal + 0.001 < pendingAmount) {
    return { ok: false, projectId, reason: "underpaid" };
  }

  // Global replay guard: one payment unlocks one project, ever.
  if (meta.whop_payment_id !== payment.id) {
    const { data: other } = await service
      .from("projects")
      .select("id")
      .eq("metadata->>whop_payment_id", payment.id)
      .neq("id", projectId)
      .limit(1)
      .maybeSingle();
    if (other) return { ok: false, projectId, reason: "payment_reused" };
  }

  const beat = plan === "beat" || metaIn.beat_only === true || metaIn.beat_only === "true";

  if (meta.whop_payment_id === payment.id)
    return { ok: true, projectId, beat, plan, amountUsd };

  meta.whop_payment_id = payment.id;
  meta.payment_reference = payment.id;
  meta.paid_at = payment.paid_at || new Date().toISOString();
  if (Number.isFinite(paidTotal)) meta.amount_usd = paidTotal;

  if (beat) {
    meta.beat_download_unlocked = true;
    meta.beat_download_unlocked_at = new Date().toISOString();
    meta.beat_download_plan = "beat";
    delete meta.whop_pending;
    await service.from("projects").update({ metadata: meta }).eq("id", projectId);
    return { ok: true, projectId, beat: true, plan, amountUsd };
  }

  const isPack = plan === "creator" || plan === "band" || plan === "pro";
  if (!isPack) {
    // $4.99 one-time: unlocks this song only.
    meta.download_unlocked = true;
    meta.download_unlocked_at = new Date().toISOString();
    meta.download_plan = plan;
  } else {
    // Credit pack: grant credits to the wallet. A pack does not unlock every song;
    // each song costs SONG_PATH_CREDITS.
    let grantedOk = false;
    try {
      const granted = await fulfillCreditPackagePurchase({
        userId: String(project.user_id),
        planId: plan,
        reference: payment.id,
      });
      grantedOk = granted.ok;
      if (!granted.ok) console.warn("[whop] credit grant failed", granted.error);
    } catch (e) {
      console.warn("[whop] credit grant error", e);
    }
    meta.credit_pack_purchased = plan;
    const rawUnlock = metaIn.unlock_song ?? pending.unlock_song;
    const unlockSong = rawUnlock === true || rawUnlock === "true";
    const legacyCheckout = rawUnlock === undefined; // opened before per-song credit unlock shipped
    if (meta.download_unlocked !== true && grantedOk && unlockSong) {
      const spent = await spendCredits({
        userId: String(project.user_id),
        amount: SONG_PATH_CREDITS,
        idempotencyKey: `song_path:${projectId}`,
        entryType: "song_path",
        projectId,
        note: `Song path unlock (${SONG_PATH_CREDITS} credits) with ${plan} pack`,
        metadata: { project_id: projectId, via: "pack_checkout" },
      });
      if (spent.ok) {
        meta.download_unlocked = true;
        meta.download_unlocked_at = new Date().toISOString();
        meta.download_plan = "credits_song_path";
        meta.credits_song_path = SONG_PATH_CREDITS;
      } else {
        console.warn("[whop] song unlock with pack credits failed", spent.error);
      }
    } else if (meta.download_unlocked !== true && legacyCheckout) {
      // Honour what in-flight checkouts promised before this change.
      meta.download_unlocked = true;
      meta.download_unlocked_at = new Date().toISOString();
      meta.download_plan = plan;
    }
  }
  delete meta.whop_pending;
  await service.from("projects").update({ metadata: meta }).eq("id", projectId);
  return { ok: true, projectId, beat: false, plan, amountUsd };
}
