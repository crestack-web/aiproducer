import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { enqueueProduceSong, getPipelineMode } from "@/lib/audio/pipeline";
import { createServiceClient } from "@/lib/supabase/server";
import { createSignedDownloadUrl, isStoragePath } from "@/lib/storage";
import { getRoexEnv } from "@/lib/env";
import { randomUUID } from "crypto";
import { getProduceQuota, type ProduceCharge } from "@/lib/produce-quota";
import { grantCredits, spendCredits } from "@/lib/credits/wallet";

type Ctx = { params: Promise<{ id: string }> };

export const maxDuration = 300;

/**
 * POST /api/projects/:id/produce
 * Authenticates, verifies ownership, enqueues PRODUCE_SONG, returns immediately.
 * Long-running work is owned by workers/production-worker.ts.
 */
export async function POST(req: Request, ctx: Ctx) {
  const { id: projectId } = await ctx.params;
  const { user, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const service = createServiceClient();
  const { data: project } = await service
    .from("projects")
    .select("id, user_id, status, title")
    .eq("id", projectId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Always create a brand-new produce job (never resume a previous run).
  // Clients may still send force/reproduce; we treat every Produce as a new attempt.
  let force = true;
  let bodyConfirm = false;
  // Console mixer state at Produce time: muted tracks stay out, a non-empty solo
  // set isolates those tracks. Absent = every Console vocal sounds.
  let mutedTaskIds: string[] = [];
  let soloTaskIds: string[] = [];
  const idList = (v: unknown): string[] =>
    Array.isArray(v)
      ? v.filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, 200)
      : [];
  try {
    const body = await req.json().catch(() => ({}));
    if (body && (body.force === false || body.force === "0") && body.allow_dedupe === true) {
      force = false;
    }
    bodyConfirm = Boolean(body && (body.confirm_credits === true || body.confirmCredits === true));
    mutedTaskIds = idList(body?.muted_task_ids);
    soloTaskIds = idList(body?.solo_task_ids);
  } catch {
    force = true;
  }

  // Per-song produce limit: AP_FREE_PRODUCES_PER_SONG included, then AP_EXTRA_PRODUCE_CREDITS each.
  // Spending credits needs explicit confirmation: body.confirm_credits or the short-lived
  // ap_produce_confirm cookie set by the client confirm dialog (ProducerView posts without a body flag).
  const confirmCredits =
    bodyConfirm ||
    new RegExp(`(?:^|;\\s*)ap_produce_confirm_${projectId}=1(?:;|$)`).test(
      req.headers.get("cookie") || ""
    );

  const quota = await getProduceQuota(service, projectId, user.id);
  let charge: ProduceCharge | null = null;
  if (quota.requiresCredits) {
    const cost = quota.extraCost;
    if (quota.balance < cost) {
      return NextResponse.json(
        {
          error: `You've used all ${quota.free} included produces for this song. Each extra produce costs ${cost} credits and your balance is ${quota.balance}.`,
          code: "PRODUCE_LIMIT_REACHED",
          cost,
          balance: quota.balance,
          used: quota.used,
          free: quota.free,
          needsCredits: true,
          canProduce: false,
        },
        { status: 402 }
      );
    }
    if (!confirmCredits) {
      return NextResponse.json(
        {
          error: `You've used all ${quota.free} included produces for this song. The next produce costs ${cost} credits.`,
          code: "PRODUCE_CONFIRM_CREDITS",
          cost,
          balance: quota.balance,
          used: quota.used,
          free: quota.free,
          canProduce: true,
        },
        { status: 402 }
      );
    }
    const ledgerKey = `produce_extra:${projectId}:${randomUUID()}`;
    const spent = await spendCredits({
      userId: user.id,
      amount: cost,
      idempotencyKey: ledgerKey,
      entryType: "produce",
      projectId,
      note: `Extra produce ${quota.nextVersionLabel} (${cost} credits)`,
      metadata: { project_id: projectId, version: quota.nextVersion, used: quota.used },
    });
    if (!spent.ok) {
      const balance = typeof spent.balance === "number" ? spent.balance : quota.balance;
      return NextResponse.json(
        {
          error:
            spent.error === "insufficient_credits"
              ? `Not enough credits for another produce (${cost} needed, balance ${balance}).`
              : "Could not charge credits for this produce. Please try again.",
          code: "PRODUCE_LIMIT_REACHED",
          cost,
          balance,
          used: quota.used,
          free: quota.free,
          needsCredits: spent.error === "insufficient_credits",
          canProduce: false,
        },
        { status: spent.error === "insufficient_credits" ? 402 : 500 }
      );
    }
    charge = { amount: cost, ledger_key: ledgerKey, charged_at: new Date().toISOString() };
  }

  const refundCharge = async (reason: string, jobId?: string) => {
    if (!charge) return;
    const res = await grantCredits({
      userId: user.id,
      amount: charge.amount,
      idempotencyKey: `produce_refund:${jobId || charge.ledger_key}`,
      entryType: "refund",
      reference: jobId || charge.ledger_key,
      note: `Refund: ${reason}`,
      metadata: { project_id: projectId, ledger_key: charge.ledger_key, job_id: jobId || null },
    });
    if (!res.ok) console.error("[produce] refund failed", { projectId, error: res.error });
    charge = null;
  };

  try {
    const result = await enqueueProduceSong(projectId, user.id, {
      force,
      mutedTaskIds,
      soloTaskIds,
    });

    if (!result?.job_id) {
      await refundCharge("produce job could not be created");
      console.error("[produce] enqueue returned no job_id", { projectId, result });
      return NextResponse.json(
        {
          error: "Could not create a production job. Please try again.",
          canProduce: true,
        },
        { status: 500 }
      );
    }

    // Force Produce must never return a prior completed/deduped job as "success"
    const deduped = Boolean((result as { deduped?: boolean }).deduped);
    const st = String(result.status || "").toLowerCase();
    if (force && (deduped || st === "complete" || st === "completed")) {
      console.error("[produce] force enqueue returned non-fresh job", {
        projectId,
        jobId: result.job_id,
        status: result.status,
        deduped,
      });
      await refundCharge("produce returned a previous run", String(result.job_id));
      return NextResponse.json(
        {
          error:
            "Could not start a fresh produce job (previous run was returned). Tap Produce again.",
          canProduce: true,
          deduped: true,
        },
        { status: 409 }
      );
    }

    // Persist the credit charge on the job so reconcileProduceRefunds can refund it if the
    // job later fails, is cancelled, or is superseded (previously never written = never refunded).
    if (charge) {
      try {
        const { data: jr } = await service
          .from("jobs")
          .select("input_data")
          .eq("id", result.job_id)
          .maybeSingle();
        const prevInput =
          jr?.input_data && typeof jr.input_data === "object"
            ? (jr.input_data as Record<string, unknown>)
            : {};
        const { error: chErr } = await service
          .from("jobs")
          .update({ input_data: { ...prevInput, credit_charge: charge } })
          .eq("id", result.job_id);
        if (chErr) console.error("[produce] could not record credit charge on job", chErr.message);
      } catch (e) {
        console.error("[produce] could not record credit charge on job", e);
      }
    }

    console.info(
      "[produce] enqueued",
      JSON.stringify({
        projectId,
        jobId: result.job_id,
        status: result.status,
        deduped,
        mode: getPipelineMode(),
      })
    );

    const res = NextResponse.json(
      {
        jobId: result.job_id,
        job_id: result.job_id,
        status: result.status,
        stage: (result as { stage?: string }).stage || result.status || "queued",
        deduped: false,
        mode: getPipelineMode(),
        message: "Production started — waiting for the studio engine",
        canProduce: true,
        version: quota.nextVersion,
        version_label: quota.nextVersionLabel,
        credits_charged: charge ? charge.amount : 0,
        quota: {
          used: quota.used,
          free: quota.free,
          extraCost: quota.extraCost,
        },
      },
      { status: 202 }
    );
    // One confirmation = one charge: clear the confirm cookie so the next paid tap asks again.
    if (charge) {
      res.cookies.set(`ap_produce_confirm_${projectId}`, "", { path: "/", maxAge: 0 });
    }
    return res;
  } catch (e) {
    const message = e instanceof Error ? e.message : "Produce failed";
    await refundCharge("produce could not start");
    console.error("[produce] enqueue failed", { projectId, message });
    const notReady =
      /record at least one vocal|upload a beat|no vocal|no beat|no recordings|active plan|selected part/i.test(
        message
      );
    const status = notReady ? 400 : 500;
    return NextResponse.json(
      {
        error: message,
        canProduce: notReady ? false : undefined,
      },
      { status }
    );
  }
}

/**
 * GET — read produce job status only (worker advances the job).
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { id: projectId } = await ctx.params;
  const { user, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const service = createServiceClient();
  const { data: project } = await service
    .from("projects")
    .select("id, user_id, status")
    .eq("id", projectId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { data: job } = await service
    .from("jobs")
    .select("*")
    .eq("project_id", projectId)
    .eq("type", "PRODUCE_SONG")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: master } = await service
    .from("audio_versions")
    .select("*")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  let master_url: string | null = null;
  const path = master?.audio_path as string | undefined;
  if (path && isStoragePath(path)) {
    try {
      master_url = await createSignedDownloadUrl(path, 3600);
    } catch {
      master_url = null;
    }
  }

  const { data: projNow } = await service
    .from("projects")
    .select("status")
    .eq("id", projectId)
    .maybeSingle();

  return NextResponse.json({
    project_status: projNow?.status || project.status,
    job,
    master,
    master_url,
    mode: getPipelineMode(),
    roex_env: getRoexEnv(),
  });
}
