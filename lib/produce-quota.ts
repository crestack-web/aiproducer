/**
 * Per-song (project) produce quota + song version numbering.
 *
 * - Every completed produce is its own song version: "<project title> V<n>".
 * - AP_FREE_PRODUCES_PER_SONG (default 5) completed produces are included per song.
 * - Beyond that, each extra produce costs AP_EXTRA_PRODUCE_CREDITS (default 5 = $0.50 face)
 *   from the AP Credits wallet. Charged when the job is accepted; refunded if the job fails.
 * - Song unlock stays project-level (projects.metadata.download_unlocked) and covers all versions.
 */
import { createServiceClient } from "@/lib/supabase/service";
import { getCreditWallet, grantCredits } from "@/lib/credits/wallet";

function intEnv(name: string, fallback: number, min: number): number {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n >= min ? n : fallback;
}

/** Completed produces included per song before credits are needed. */
export function freeProducesPerSong(): number {
  return intEnv("AP_FREE_PRODUCES_PER_SONG", 5, 0);
}

/** Credits charged for each produce past the free limit (1 credit = $0.01). */
export function extraProduceCredits(): number {
  return intEnv("AP_EXTRA_PRODUCE_CREDITS", 5, 1);
}

export function versionLabel(n: number): string {
  return `V${Math.max(1, Math.floor(n) || 1)}`;
}

export function versionTitle(projectTitle: string | null | undefined, n: number): string {
  const t = (projectTitle || "").trim() || "Untitled";
  return `${t} ${versionLabel(n)}`;
}

type Service = ReturnType<typeof createServiceClient>;

// Must match the Postgres enums exactly: an unknown enum value makes the whole query fail.
// song_status = assembling | mixing | mastering | ready | failed
// job_status  = queued | processing | complete | failed | cancelled
const READY_SONG_STATUSES = ["ready"];
const DONE_JOB_STATUSES = ["complete"];
const FAILED_JOB_STATUSES = ["failed", "cancelled"];

function jobMasterPath(out: Record<string, unknown>): string {
  return (
    (typeof out.master_storage_path === "string" && out.master_storage_path) ||
    (typeof out.master_path === "string" && out.master_path) ||
    (typeof out.masterPath === "string" && out.masterPath) ||
    ""
  );
}

/**
 * Number of completed produce outputs for a project.
 * Uses the larger of ready `songs` rows and completed PRODUCE_SONG jobs with a master
 * (songs inserts are best-effort, so jobs act as a floor). Failed jobs never count.
 */
export async function countCompletedProduces(service: Service, projectId: string): Promise<number> {
  const { count: songCount } = await service
    .from("songs")
    .select("id", { count: "exact", head: true })
    .eq("project_id", projectId)
    .in("status", READY_SONG_STATUSES);

  let jobCount = 0;
  const { data: jobs } = await service
    .from("jobs")
    .select("id, output_data")
    .eq("project_id", projectId)
    .eq("type", "PRODUCE_SONG")
    .in("status", DONE_JOB_STATUSES);
  for (const j of jobs || []) {
    const out =
      j.output_data && typeof j.output_data === "object"
        ? (j.output_data as Record<string, unknown>)
        : {};
    if (jobMasterPath(out)) jobCount += 1;
  }
  return Math.max(Number(songCount) || 0, jobCount);
}

/**
 * Next version number for a new songs row: max(max(version), count of ready rows) + 1.
 * Legacy rows all have version=1, so the count keeps numbering correct without a backfill.
 * Computed in the same server call that inserts the row (single produce job per insert).
 */
export async function nextSongVersion(service: Service, projectId: string): Promise<number> {
  const { data: rows } = await service
    .from("songs")
    .select("version")
    .eq("project_id", projectId)
    .in("status", READY_SONG_STATUSES);
  let maxV = 0;
  let n = 0;
  for (const r of rows || []) {
    n += 1;
    const v = Number((r as { version?: unknown }).version) || 0;
    if (v > maxV) maxV = v;
  }
  return Math.max(maxV, n) + 1;
}

export type ProduceCharge = {
  amount: number;
  ledger_key: string;
  charged_at: string;
  refunded?: boolean;
  refunded_at?: string;
};

/**
 * Refund extra-produce credits for any failed produce jobs on this project that were charged
 * and not yet refunded. Idempotent (ledger key produce_refund:<jobId>).
 */
export async function reconcileProduceRefunds(
  service: Service,
  projectId: string,
  userId: string
): Promise<void> {
  const { data: failed } = await service
    .from("jobs")
    .select("id, status, input_data")
    .eq("project_id", projectId)
    .eq("type", "PRODUCE_SONG")
    .in("status", FAILED_JOB_STATUSES);
  for (const j of failed || []) {
    const input =
      j.input_data && typeof j.input_data === "object"
        ? ({ ...(j.input_data as Record<string, unknown>) } as Record<string, unknown>)
        : {};
    const charge = input.credit_charge as ProduceCharge | undefined;
    if (!charge || typeof charge !== "object" || charge.refunded) continue;
    // Never trust the amount on the job row: jobs are owner-writable via RLS,
    // so a forged credit_charge.amount would mint credits. Refund only what
    // the ledger proves was actually debited from this user for produce.
    const ledgerKey = typeof charge.ledger_key === "string" ? charge.ledger_key : "";
    if (!ledgerKey) continue;
    const { data: debit } = await service
      .from("credit_ledger")
      .select("amount, entry_type, user_id")
      .eq("idempotency_key", ledgerKey)
      .eq("user_id", userId)
      .eq("entry_type", "produce")
      .maybeSingle();
    const debitAmount = Math.floor(Number(debit?.amount) || 0);
    if (!debit || debitAmount >= 0) continue;
    const amount = -debitAmount;
    // One refund per debit, however it was first issued.
    const { data: priorRefund } = await service
      .from("credit_ledger")
      .select("id")
      .eq("user_id", userId)
      .eq("entry_type", "refund")
      .eq("metadata->>ledger_key", ledgerKey)
      .limit(1)
      .maybeSingle();
    if (priorRefund) continue;
    const res = await grantCredits({
      userId,
      amount,
      idempotencyKey: `produce_refund:${j.id}`,
      entryType: "refund",
      reference: String(j.id),
      note: `Refund: extra produce failed (${amount} credits)`,
      metadata: { project_id: projectId, job_id: j.id, ledger_key: charge.ledger_key },
    });
    if (res.ok) {
      input.credit_charge = { ...charge, refunded: true, refunded_at: new Date().toISOString() };
      await service.from("jobs").update({ input_data: input }).eq("id", j.id);
    } else {
      console.warn("[produce-quota] refund failed", j.id, res.error);
    }
  }
}

export type ProduceQuota = {
  used: number;
  free: number;
  remainingFree: number;
  /** Credits the NEXT produce costs (0 while within the free limit) */
  nextCost: number;
  extraCost: number;
  balance: number;
  requiresCredits: boolean;
  canAfford: boolean;
  nextVersion: number;
  nextVersionLabel: string;
  latestVersionLabel: string | null;
  /** e.g. "Produce 3 of 5" or "5 of 5 used, next produce costs 50 credits" */
  label: string;
};

export async function getProduceQuota(
  service: Service,
  projectId: string,
  userId: string
): Promise<ProduceQuota> {
  await reconcileProduceRefunds(service, projectId, userId).catch((e) =>
    console.warn("[produce-quota] reconcile", e instanceof Error ? e.message : e)
  );
  const used = await countCompletedProduces(service, projectId);
  const free = freeProducesPerSong();
  const extraCost = extraProduceCredits();
  const requiresCredits = used >= free;
  const nextCost = requiresCredits ? extraCost : 0;
  const wallet = await getCreditWallet(userId);
  const balance = wallet.balance;
  const nextVersion = used + 1;
  const label = requiresCredits
    ? `${Math.min(used, free)} of ${free} used, next produce costs ${extraCost} credits`
    : `Produce ${used + 1} of ${free}`;
  return {
    used,
    free,
    remainingFree: Math.max(0, free - used),
    nextCost,
    extraCost,
    balance,
    requiresCredits,
    canAfford: !requiresCredits || balance >= extraCost,
    nextVersion,
    nextVersionLabel: versionLabel(nextVersion),
    latestVersionLabel: used > 0 ? versionLabel(used) : null,
    label,
  };
}
