import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { safeAppReturnPath } from "@/lib/return-path";
import { fulfillWhopPayment, whopFindPaidPayment, whopGetPayment, type WhopPayment } from "@/lib/whop";

/** Whop sends the buyer here after checkout. We re-read the payment from Whop before unlocking. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const origin = process.env.NEXT_PUBLIC_APP_URL || `${url.protocol}//${url.host}`;
  const projectId = url.searchParams.get("project_id") || "";
  const paymentId = url.searchParams.get("payment_id") || url.searchParams.get("receipt_id") || "";
  // Where the buyer started checkout (e.g. the Console); falls back to the Studio page
  const back = safeAppReturnPath(url.searchParams.get("return")) || (projectId ? `/app/studio/${projectId}` : null);
  const failDest = back ? `${origin}${back}?paywall=1&pay=failed` : `${origin}/app?pay=failed`;

  let payment: WhopPayment | null = null;
  try {
    if (paymentId) {
      payment = await whopGetPayment(paymentId);
    } else if (projectId) {
      const { data: project } = await createServiceClient()
        .from("projects").select("metadata").eq("id", projectId).maybeSingle();
      const pending = ((project?.metadata || {}) as Record<string, unknown>).whop_pending as
        | { variant_id?: string } | undefined;
      if (pending?.variant_id) payment = await whopFindPaidPayment(pending.variant_id);
    }
  } catch {
    return NextResponse.redirect(failDest);
  }
  if (!payment) {
    // Payment may still be settling; the webhook will unlock it.
    return NextResponse.redirect(back ? `${origin}${back}?pay=pending` : `${origin}/app?pay=pending`);
  }

  const r = await fulfillWhopPayment(payment, { projectId });
  if (!r.ok || !r.projectId) return NextResponse.redirect(failDest);

  const dest = r.beat ? `/app/studio/${r.projectId}` : back || `/app/studio/${r.projectId}`;
  // Extra params let the browser pixel attribute the conversion (kind / value / event id).
  const params = new URLSearchParams({ pay: "success" });
  if (r.beat) params.set("beat_unlocked", "1");
  else params.set("unlocked", "1");
  if (r.plan) params.set("kind", r.plan);
  if (Number.isFinite(r.amountUsd)) params.set("paid", String(r.amountUsd));
  params.set("ref", payment.id);
  const sep = dest.includes("?") ? "&" : "?";
  return NextResponse.redirect(`${origin}${dest}${sep}${params.toString()}`);
}
