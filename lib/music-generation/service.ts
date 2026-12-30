import { createServiceClient } from "@/lib/supabase/server";
import { after } from "next/server";
import { spendCredits, grantCredits } from "@/lib/credits/wallet";
import { beatPath, uploadBuffer } from "@/lib/storage";
import { fetchWithTimeout, PROVIDER_DOWNLOAD_TIMEOUT_MS } from "@/lib/fetch-timeout";
import { buildInstrumentalPrompt } from "./provider";
import type { MusicGenerationProvider } from "./provider";
import { MockMusicProvider } from "./mock-provider";
import { ReplicateMusicProvider } from "./replicate-provider";
import { ElevenLabsMusicProvider } from "./elevenlabs-provider";
import { MurekaMusicProvider } from "./mureka-provider";
import { DaydreamMusicProvider, hasDaydreamKey } from "./daydream-provider";
import { LyriaMusicProvider, hasOpenRouterKey, lyriaModel } from "./lyria-provider";
import type {
  GeneratedMusicAsset,
  GenerationKind,
  MusicGenerationPlan,
  MusicGenerationRequest,
  MusicJobStatus,
  MusicProviderName,
  ProviderGenerateResult,
} from "./types";
import { MusicGenerationError, publicErrorMessage, sanitizeClientErrorMessage, publicBeatLimitMessage } from "./types";
import {
  analyzeBeatQc,
  beatRegenerationHint,
  selectBestBeatCandidate,
  shouldRegenerateBeat,
  type BeatQcReport,
} from "@/lib/audio/beat-qc";
import {
  assertBeatGenAllowed,
  estimateBeatCostUsd,
  DEFAULT_FULL_BEAT_SEC,
  isPaidBeatSubscriber,
  FREE_BEAT_GEN_COUNT,
  BEAT_CREDIT_COST,
  getBeatGenQuota,
} from "./beat-quota";

export function getMusicGenerationMode(): "mock" | "provider" {
  const m = (process.env.MUSIC_GENERATION_MODE || "").toLowerCase();
  if (m === "mock") return "mock";
  if (m === "provider") return "provider";
  // Prefer real providers when keys exist
  if (
    hasOpenRouterKey() ||
    process.env.DAYDREAM_API?.trim() ||
    process.env.DAYDREAM_API_KEY?.trim() ||
    process.env.DAYDREAM_KEY?.trim() ||
    process.env.ELEVENLABS_API_KEY?.trim() ||
    process.env.ELEVEN_API_KEY?.trim() ||
    process.env.REPLICATE_API_TOKEN?.trim() ||
    process.env.MUREKA_API_KEY?.trim()
  ) {
    return "provider";
  }
  return "mock";
}

export function getMusicProvider(): MusicGenerationProvider {
  if (getMusicGenerationMode() === "mock") return new MockMusicProvider();
  const name = (
    process.env.MUSIC_PROVIDER ||
    process.env.MUSIC_GENERATION_PROVIDER ||
    ""
  )
    .toLowerCase()
    .trim();
  if (name === "mock") return new MockMusicProvider();
  if (name === "daydream") return new DaydreamMusicProvider();
  if (name === "mureka") return new MurekaMusicProvider();
  if (name === "replicate") return new ReplicateMusicProvider();
  if (name === "elevenlabs" || name === "eleven") return new ElevenLabsMusicProvider();
  if (name === "lyria" || name === "gemini") return new LyriaMusicProvider();
  // Auto: Lyria 3 Pro through OpenRouter first when its key is present (falls back to
  // ElevenLabs in tickMusicGenerationJob), then Daydream, ElevenLabs, Mureka, Replicate.
  if (hasOpenRouterKey()) {
    return new LyriaMusicProvider();
  }
  // Daydream first when key present (ElevenLabs Music alternative), then ElevenLabs, Mureka, Replicate
  if (hasDaydreamKey()) {
    return new DaydreamMusicProvider();
  }
  if ((process.env.MUREKA_API_KEY || "").trim() && (process.env.MUSIC_PROVIDER_AUTO_PREFER || "").toLowerCase() === "mureka") {
    return new MurekaMusicProvider();
  }
  if ((process.env.ELEVENLABS_API_KEY || process.env.ELEVEN_API_KEY || "").trim()) {
    return new ElevenLabsMusicProvider();
  }
  if ((process.env.MUREKA_API_KEY || "").trim()) {
    return new MurekaMusicProvider();
  }
  if ((process.env.REPLICATE_API_TOKEN || process.env.REPLICATE_API_KEY || "").trim()) {
    return new ReplicateMusicProvider();
  }
  return new ElevenLabsMusicProvider();
}

function limits() {
  return {
    maxPerDay: Number(process.env.MAX_GENERATIONS_PER_USER_PER_DAY || 30),
    maxPreview: Number(process.env.MAX_PREVIEW_GENERATIONS_PER_DAY || 20),
    maxFull: Number(process.env.MAX_FULL_GENERATIONS_PER_DAY || 15),
  };
}

async function assertWithinDailyLimits(userId: string, kind: GenerationKind) {
  const supabase = createServiceClient();
  const since = new Date();
  since.setUTCHours(0, 0, 0, 0);
  // Only successful gens count — failed attempts must not lock users out
  const { count, error } = await supabase
    .from("music_generation_jobs")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("status", "COMPLETED")
    .not("audio_path", "is", null)
    .gte("created_at", since.toISOString());
  if (error) {
    console.warn("[music-gen] limit check skipped", error.message);
    return;
  }
  const lim = limits();
  // Guard against misconfigured env (0) locking everyone out
  const maxPerDay = Math.max(1, lim.maxPerDay || 20);
  const maxPreview = Math.max(1, lim.maxPreview || 15);
  const maxFull = Math.max(1, lim.maxFull || 10);
  if ((count || 0) >= maxPerDay) {
    throw new MusicGenerationError("LIMIT_EXCEEDED", "Daily generation limit reached");
  }
  const { count: kCount } = await supabase
    .from("music_generation_jobs")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("kind", kind)
    .eq("status", "COMPLETED")
    .not("audio_path", "is", null)
    .gte("created_at", since.toISOString());
  const cap = kind === "preview" ? maxPreview : maxFull;
  if ((kCount || 0) >= cap) {
    throw new MusicGenerationError("LIMIT_EXCEEDED", `Daily ${kind} generation limit reached`);
  }
}

function logJob(fields: Record<string, unknown>) {
  console.info("[music-gen]", JSON.stringify(fields));
}

export function createMusicGenerationPlan(input: {
  genre?: string | null;
  mood?: string | null;
  tempo?: number | null;
  bpm?: number | null;
  key?: string | null;
  prompt?: string | null;
  energy?: string | null;
  structure?: string | null;
  instrumentation?: string | null;
  referenceStyle?: string | null;
  groove?: string | null;
  drumDensity?: string | null;
  brightness?: string | null;
  avoid?: string | null;
  genreSecondary?: string | null;
  genreBlend?: number | null;
  kind?: GenerationKind;
  durationSec?: number;
}): MusicGenerationPlan {
  const genre = input.genre || "R&B";
  const mood = input.mood || "Emotional";
  const bpm = input.bpm ?? input.tempo ?? 95;
  const energy = input.energy || undefined;
  const instrumentation = input.instrumentation || undefined;
  const referenceStyle = input.referenceStyle || undefined;
  const prompt = buildInstrumentalPrompt({
    prompt: input.prompt || undefined,
    genre,
    genreSecondary: input.genreSecondary || undefined,
    genreBlend: typeof input.genreBlend === "number" ? input.genreBlend : undefined,
    mood,
    bpm,
    key: input.key || undefined,
    energy,
    structure: input.structure || undefined,
    instrumentation,
    groove: input.groove || undefined,
    drumDensity: input.drumDensity || undefined,
    brightness: input.brightness || undefined,
    avoid: input.avoid || undefined,
    referenceStyle,
  });
  return {
    shouldGenerate: true,
    instrumentalOnly: true,
    genre,
    mood,
    bpm,
    key: input.key || undefined,
    durationSec: input.durationSec,
    kind: input.kind || "preview",
    prompt,
    reason: "instrumental foundation before recording vocals.",
    energy,
    structure: input.structure || undefined,
    instrumentation,
    referenceStyle,
  };
}

const TERMINAL_JOB_STATUSES = ["FAILED", "CANCELLED"];

/**
 * Best-effort, idempotent refund of a beat credit debit. Returns false when the
 * refund could not be recorded so callers can surface it for reconciliation.
 */
async function refundBeatCharge(opts: {
  userId: string;
  chargeKey: string;
  amount: number;
  reference?: string;
  note: string;
}): Promise<boolean> {
  if (!opts.userId || opts.amount <= 0) return false;
  try {
    const refund = await grantCredits({
      userId: opts.userId,
      amount: Math.floor(opts.amount),
      idempotencyKey: `beat-refund:${opts.chargeKey}`,
      entryType: "refund",
      reference: opts.reference,
      note: opts.note,
    });
    if (!refund.ok) {
      console.error("[music-gen] beat refund needs reconciliation", opts.chargeKey, refund.error);
      return false;
    }
    return true;
  } catch (refundError) {
    console.error("[music-gen] beat refund needs reconciliation", opts.chargeKey, refundError);
    return false;
  }
}

/**
 * Refund a job's beat debit, verified against the ledger (never trusting
 * amounts on the job row). Idempotent via refundBeatCharge's ledger key.
 */
async function refundVerifiedBeatDebit(job: {
  id: string;
  user_id: string;
  idempotency_key?: string | null;
  input_data?: unknown;
}): Promise<void> {
  const supabase = createServiceClient();
  const input =
    job.input_data && typeof job.input_data === "object"
      ? (job.input_data as Record<string, unknown>)
      : {};
  const chargeKey =
    typeof input.charge_key === "string" && input.charge_key
      ? input.charge_key
      : job.idempotency_key
        ? `beat-charge:${job.idempotency_key}`
        : null;
  if (!chargeKey) return;
  const { data: debit, error: debitError } = await supabase
    .from("credit_ledger")
    .select("amount")
    .eq("user_id", job.user_id)
    .eq("idempotency_key", chargeKey)
    .maybeSingle();
  if (debitError) throw debitError;
  if (debit && Number(debit.amount) < 0) {
    await refundBeatCharge({
      userId: job.user_id,
      chargeKey,
      amount: -Number(debit.amount),
      reference: job.id,
      note: "Refund for failed beat generation",
    });
  }
}

const NON_TERMINAL_JOB_STATUSES = [
  "CREATED",
  "SUBMITTING",
  "GENERATING",
  "DOWNLOADING",
  "PROCESSING",
];

function staleJobCutoffIso(): string {
  const minutes = Math.max(
    5,
    Math.floor(Number(process.env.MUSIC_JOB_STALE_MINUTES)) || 20
  );
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

/**
 * Reap stuck music-generation jobs: non-terminal rows older than
 * MUSIC_JOB_STALE_MINUTES (default 20 — well past the 300s route limit and
 * provider poll deadlines) whose process died mid-flight. They are marked
 * FAILED with a conditional update (only the reaper that wins the
 * transition refunds), and any verified credit debit is refunded
 * idempotently. Bounded per call; hooked into enqueue + job polling so it
 * actually runs without a cron. There is no updated_at column, so age is
 * measured from created_at — a job still legitimately generating after the
 * threshold would have exceeded every provider deadline anyway.
 */
export async function reapStaleMusicJobs(opts?: {
  userId?: string;
  limit?: number;
}): Promise<{ reaped: number }> {
  const supabase = createServiceClient();
  const cutoff = staleJobCutoffIso();
  let query = supabase
    .from("music_generation_jobs")
    .select("id, user_id, status, idempotency_key, input_data, created_at")
    .in("status", NON_TERMINAL_JOB_STATUSES)
    .lt("created_at", cutoff)
    .order("created_at", { ascending: true })
    .limit(Math.max(1, Math.min(25, opts?.limit ?? 5)));
  if (opts?.userId) query = query.eq("user_id", opts.userId);
  const { data: stale, error } = await query;
  if (error) {
    console.warn("[music-gen] stale job reap skipped", error.message);
    return { reaped: 0 };
  }
  let reaped = 0;
  for (const job of stale || []) {
    const { data: claimed } = await supabase
      .from("music_generation_jobs")
      .update({
        status: "FAILED",
        error_type: "TIMEOUT",
        error_message: publicErrorMessage("TIMEOUT"),
        progress: 100,
        stage: "reaped_stale",
        completed_at: new Date().toISOString(),
      })
      .eq("id", job.id)
      .in("status", NON_TERMINAL_JOB_STATUSES)
      .lt("created_at", cutoff)
      .select("id")
      .maybeSingle();
    if (!claimed) continue;
    reaped += 1;
    logJob({ event: "reaped_stale", generationJobId: job.id, wasStatus: job.status });
    try {
      await refundVerifiedBeatDebit(job);
    } catch (refundError) {
      console.error("[music-gen] stale job refund needs reconciliation", job.id, refundError);
    }
  }
  return { reaped };
}

/**
 * Variant B cost gate. B used to enqueue with skipQuotaCheck and no charge,
 * doubling provider cost on every beat. Policy (least product-breaking):
 *  - Paid-plan users: B included (daily caps still apply below).
 *  - Free users: B only while the free allowance covers BOTH beats — B's
 *    completed row counts against the free limit like any beat, so the
 *    dual option consumes two free generations, not one.
 *  - Credit-paid primary: B is skipped. The user paid credits for one beat;
 *    silently charging double, or giving a second paid generation free,
 *    are both wrong. (AP_VARIANT_B_ENABLED=0 disables B entirely.)
 * Throws LIMIT_EXCEEDED/VARIANT_B_SKIPPED, which the generate-beat route
 * already treats as a non-fatal "no variant" outcome.
 */
async function assertVariantBAllowed(
  req: MusicGenerationRequest,
  idem: string
): Promise<void> {
  const skip = (reason: string) => {
    throw new MusicGenerationError("LIMIT_EXCEEDED", reason, {
      details: { code: "VARIANT_B_SKIPPED", canBillable: false, canSubscribe: false },
    });
  };
  if ((process.env.AP_VARIANT_B_ENABLED || "").trim() === "0") {
    skip("Variant B disabled");
  }
  const supabase = createServiceClient();
  const parentId = idem.startsWith("beat-b:") ? idem.slice("beat-b:".length) : null;
  if (parentId) {
    const { data: parent } = await supabase
      .from("music_generation_jobs")
      .select("input_data")
      .eq("id", parentId)
      .eq("user_id", req.userId)
      .maybeSingle();
    const parentInput =
      parent?.input_data && typeof parent.input_data === "object"
        ? (parent.input_data as Record<string, unknown>)
        : {};
    if (parentInput.billable_generation === true) {
      skip("Variant B is not included on a credit-paid beat");
    }
  }
  if (await isPaidBeatSubscriber(req.userId)) return;
  const snap = await getBeatGenQuota(req.userId);
  const { data: inFlight, error } = await supabase
    .from("music_generation_jobs")
    .select("id, input_data")
    .eq("user_id", req.userId)
    .in("status", NON_TERMINAL_JOB_STATUSES)
    .limit(20);
  if (error) skip("Variant B quota check unavailable");
  const inFlightPrimary = (inFlight || []).filter((j) => {
    const input =
      j.input_data && typeof j.input_data === "object"
        ? (j.input_data as Record<string, unknown>)
        : {};
    return !(Number(input.variant_index) > 0);
  }).length;
  // Primary (in-flight) + B must both fit in the free allowance.
  if (snap.usedSuccessful + inFlightPrimary >= snap.freeLimit) {
    skip("Variant B would exceed the free beat allowance");
  }
}

export async function enqueueMusicGeneration(
  req: MusicGenerationRequest
): Promise<{ jobId: string; status: MusicJobStatus; deduped?: boolean }> {
  const supabase = createServiceClient();
  const kind: GenerationKind = req.kind || "preview";
  const idem =
    req.idempotencyKey ||
    `music:${req.userId}:${req.projectId}:${kind}:${(req.prompt || "").slice(0, 40)}`;
  // Scope the credit debit to this enqueue attempt. A retry after a failed,
  // refunded beat must be charged again, while duplicate submits of the same
  // attempt still dedupe on the job idempotency key.
  const attemptToken = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const chargeKey = `beat-charge:${idem}:${attemptToken}`;

  // Opportunistic reaper: clear this user's stuck jobs (and refund verified
  // debits) so a dead job cannot block quota/in-flight checks forever.
  await reapStaleMusicJobs({ userId: req.userId, limit: 5 }).catch(() => undefined);

  const { data: existing } = await supabase
    .from("music_generation_jobs")
    .select("id, status, user_id")
    .eq("idempotency_key", idem)
    .maybeSingle();
  if (existing) {
    const terminal = TERMINAL_JOB_STATUSES.includes(existing.status);
    if (!terminal && existing.user_id !== req.userId) {
      // Never return (or hijack) another account's job for a client-supplied key.
      throw new MusicGenerationError(
        "LIMIT_EXCEEDED",
        "That beat request is already in progress. Try again shortly.",
        { details: { code: "BEAT_GEN_IN_FLIGHT", canBillable: false, canSubscribe: false } }
      );
    }
    if (!terminal) {
      return { jobId: existing.id, status: existing.status as MusicJobStatus, deduped: true };
    }
    // Failed attempts must not permanently occupy the key: retire it so the
    // artist can retry the same beat as a fresh billable action.
    try {
      await supabase
        .from("music_generation_jobs")
        .update({ idempotency_key: `retired:${existing.id}` })
        .eq("id", existing.id);
    } catch {
      /* the insert below will surface a real conflict */
    }
  }

  // New generation only — successful COMPLETED jobs consume quota; failures do not
  const requestedSec = Math.round(req.durationSec || DEFAULT_FULL_BEAT_SEC);
  // Variant B is cost-gated (see assertVariantBAllowed), not quota-free.
  if (req.skipQuotaCheck) await assertVariantBAllowed(req, idem);
  const quotaSnap = req.skipQuotaCheck
    ? ({
        allowed: true,
        isPaid: false,
        usedSuccessful: 0,
        freeBaseAllowance: FREE_BEAT_GEN_COUNT,
        downloadUnlocks: 0,
        freeLimit: FREE_BEAT_GEN_COUNT,
        usedSecondsThisMonth: 0,
        paidSecondsBudget: 0,
        freeMaxDurationSec: 90,
        remainingFree: 0,
        billableGeneration: false,
        message: null,
        costUsdEstimate: 0,
        perSongGensUsed: 0,
        perSongGensMax: 3,
      } as unknown as Awaited<ReturnType<typeof assertBeatGenAllowed>>)
    : await assertBeatGenAllowed(req.userId, requestedSec, {
        projectId: req.projectId,
        forceBillable: req.forceBillable,
      });
  // Section / AI beat edits: Artist & Band only
  if (req.editSection && String(req.editSection).trim()) {
    const paid = await isPaidBeatSubscriber(req.userId);
    if (!paid) {
      throw new MusicGenerationError(
        "LIMIT_EXCEEDED",
        "AI beat editing is included on Artist, Band, and Record Label. Keep the beat you generated, or subscribe to rework sections.",
        {
          details: {
            code: "BEAT_EDIT_PAID_ONLY",
            canSubscribe: true,
          },
        }
      );
    }
  }
  await assertWithinDailyLimits(req.userId, kind);

  const { data: project } = await supabase
    .from("projects")
    .select("id, user_id, genre, mood, tempo, prompt")
    .eq("id", req.projectId)
    .eq("user_id", req.userId)
    .maybeSingle();
  if (!project) throw new MusicGenerationError("UNAUTHORIZED", "Project not found or not owned by user");

  // Variant B shares the parent user action. It must never rewrite the
  // project's billing metadata: A and B finish in arbitrary order and
  // last-writer-wins would erase the credit-paid flag.
  const isVariant = Number(req.variantIndex) > 0;

  // Stamp free-slot metadata immediately so sequential gate sees an open free project
  // even before the job reaches COMPLETED (prevents parallel free gens).
  if (!isVariant && !quotaSnap.isPaid && !quotaSnap.billableGeneration) {
    try {
      const { data: projRow } = await supabase
        .from("projects")
        .select("metadata")
        .eq("id", req.projectId)
        .maybeSingle();
      const prevMeta =
        projRow?.metadata && typeof projRow.metadata === "object"
          ? (projRow.metadata as Record<string, unknown>)
          : {};
      await supabase
        .from("projects")
        .update({
          metadata: {
            ...prevMeta,
            free_beat_generation: true,
            free_beat_slot: true,
            beat_generation_billable: false,
            beat_paid_with_credits: false,
          },
        })
        .eq("id", req.projectId)
        .eq("user_id", req.userId);
    } catch (e) {
      console.warn("[music-gen] free slot stamp failed", e);
    }
  } else if (!isVariant && !quotaSnap.isPaid && quotaSnap.billableGeneration) {
    try {
      const { data: projRow } = await supabase
        .from("projects")
        .select("metadata")
        .eq("id", req.projectId)
        .maybeSingle();
      const prevMeta =
        projRow?.metadata && typeof projRow.metadata === "object"
          ? (projRow.metadata as Record<string, unknown>)
          : {};
      await supabase
        .from("projects")
        .update({
          metadata: {
            ...prevMeta,
            free_beat_generation: false,
            free_beat_slot: false,
            beat_generation_billable: true,
            // Billable beats are paid in AP Credits at generation time.
            beat_paid_with_credits: true,
          },
        })
        .eq("id", req.projectId)
        .eq("user_id", req.userId);
    } catch {
      /* ignore */
    }
  }

  // Beats beyond the free allowance are paid with credits, charged once per generation.
  let beatCreditsCharged = false;
  const billableByCredits =
    !quotaSnap.isPaid && quotaSnap.billableGeneration && !req.skipQuotaCheck;
  if (billableByCredits) {
    const beatCost = BEAT_CREDIT_COST;
    const spent = await spendCredits({
      userId: req.userId,
      amount: beatCost,
      idempotencyKey: chargeKey,
      entryType: "beat",
      projectId: req.projectId,
      note: `Beat generation (${beatCost} credits)`,
    });
    if (!spent.ok) {
      throw new MusicGenerationError(
        "LIMIT_EXCEEDED",
        spent.error === "insufficient_credits"
          ? `Not enough credits for a new beat (${beatCost} needed, balance ${spent.balance ?? 0}).`
          : "Could not charge credits for this beat. Please try again.",
        {
          details: {
            code: "BEAT_NEEDS_CREDITS",
            needsCredits: true,
            cost: beatCost,
            balance: spent.balance ?? 0,
            estimatedCostUsd: estimateBeatCostUsd(requestedSec),
          },
        }
      );
    }
    beatCreditsCharged = !spent.alreadyApplied;
  }

  const plan = createMusicGenerationPlan({
    genre: req.genre ?? project.genre,
    mood: req.mood ?? project.mood,
    tempo: req.bpm ?? (project as { tempo?: number }).tempo,
    bpm: req.bpm ?? (project as { tempo?: number }).tempo,
    prompt: req.prompt ?? (project as { prompt?: string }).prompt,
    energy: req.energy,
    instrumentation: req.instrumentation,
    groove: req.groove,
    drumDensity: req.drumDensity,
    brightness: req.brightness,
    avoid: req.avoid,
    genreSecondary: req.genreSecondary,
    genreBlend: req.genreBlend,
    key: req.key,
    structure: req.structure,
    referenceStyle: req.referenceStyle,
    kind,
    durationSec: req.durationSec ?? requestedSec,
  });

  const provider = getMusicProvider();
  const mode = getMusicGenerationMode();

  const { data: job, error } = await supabase
    .from("music_generation_jobs")
    .insert({
      project_id: req.projectId,
      user_id: req.userId,
      status: "CREATED",
      kind,
      provider: provider.name,
      mode,
      prompt: req.editSection
        ? `${plan.prompt}\n\nSection edit focus: regenerate the ${req.editSection} region. ${req.prompt || ""}. Instrumental only. Keep continuity with surrounding sections.`
        : plan.prompt,
      genre: plan.genre,
      mood: plan.mood,
      bpm: plan.bpm,
      duration_sec: plan.durationSec,
      idempotency_key: idem,
      progress: 0,
      input_data: {
        plan,
        beat_tuning: {
          genre: req.genre ?? project.genre,
          genreSecondary: req.genreSecondary,
          genreBlend: req.genreSecondary ? req.genreBlend : undefined,
          mood: req.mood ?? project.mood,
          bpm: req.bpm ?? (project as { tempo?: number }).tempo,
          key: req.key,
          structure: req.structure,
          energy: req.energy,
          instrumentation: req.instrumentation,
          groove: req.groove,
          drumDensity: req.drumDensity,
          brightness: req.brightness,
          avoid: req.avoid,
          referenceStyle: req.referenceStyle,
        },
        duration_sec: plan.durationSec ?? requestedSec,
        estimated_cost_usd: estimateBeatCostUsd(plan.durationSec ?? requestedSec),
        cost_rate_usd_per_sec: Number(process.env.ELEVENLABS_MUSIC_COST_PER_SEC_USD || 0.00583),
        free_beat_generation: !isVariant && !quotaSnap.billableGeneration && !quotaSnap.isPaid,
        billable_generation: !isVariant && Boolean(quotaSnap.billableGeneration),
        variant_index: Number(req.variantIndex) || 0,
        charge_key: billableByCredits ? chargeKey : null,
        edit_section: req.editSection || null,
      },
    })
    .select("id, status")
    .single();

  if (error || !job) {
    const { data: again } = await supabase
      .from("music_generation_jobs")
      .select("id, status, user_id")
      .eq("idempotency_key", idem)
      .maybeSingle();
    const againTerminal =
      again != null && TERMINAL_JOB_STATUSES.includes(again.status);
    // The debit succeeded but this row did not: return the credits rather than
    // charging for a generation that never started (or was deduped away).
    if (beatCreditsCharged) {
      await refundBeatCharge({
        userId: req.userId,
        chargeKey,
        amount: BEAT_CREDIT_COST,
        reference: idem,
        note: againTerminal
          ? "Refund: beat attempt ended before the job started"
          : "Refund: duplicate beat enqueue",
      });
    }
    if (again && again.user_id === req.userId && !againTerminal) {
      // Another worker owns this exact action; reuse its job.
      return { jobId: again.id, status: again.status as MusicJobStatus, deduped: true };
    }
    throw error || new Error("Could not create music generation job");
  }

  logJob({ event: "enqueued", generationJobId: job.id, songId: req.projectId, provider: provider.name, mode, kind });
  after(async () => {
    try {
      await tickMusicGenerationJob(job.id);
    } catch (e) {
      console.error("[music-gen] tick failed", job.id, e instanceof Error ? e.message : e);
    }
  });
  return { jobId: job.id, status: "CREATED" };
}

export async function tickMusicGenerationJob(jobId: string) {
  const supabase = createServiceClient();
  const { data: job } = await supabase.from("music_generation_jobs").select("*").eq("id", jobId).single();
  if (!job) throw new MusicGenerationError("NOT_FOUND", "Job not found");
  if (["COMPLETED", "FAILED", "CANCELLED"].includes(job.status)) return job;

  // Resume path: add-instrument / around-vocal jobs already hold a paid
  // Mureka task ID (submitted by their routes). Claim GENERATING ->
  // SUBMITTING atomically and poll that task; never submit a new one.
  const isResume =
    (job.kind === "add_instrument" || job.kind === "around_vocal") &&
    job.provider === "mureka" &&
    typeof job.provider_prediction_id === "string" &&
    job.provider_prediction_id.length > 0 &&
    job.status === "GENERATING";

  // Only one worker/poll may submit a billable provider request for this job.
  const { data: claimed, error: claimError } = await supabase
    .from("music_generation_jobs")
    .update({
      status: "SUBMITTING",
      progress: 10,
      stage: isResume ? "resume" : "submit",
    })
    .eq("id", jobId)
    .eq("status", isResume ? "GENERATING" : "CREATED")
    .select("id")
    .maybeSingle();
  if (claimError) throw claimError;
  if (!claimed) return job;

  const provider: MusicGenerationProvider = isResume
    ? new MurekaMusicProvider()
    : getMusicProvider();
  const started = Date.now();

  try {

    if (provider.checkAvailability && getMusicGenerationMode() === "provider") {
      try {
        await provider.checkAvailability();
      } catch (e) {
        if (e instanceof MusicGenerationError && e.errorType !== "BILLING_REQUIRED") throw e;
      }
    }

    const prompt = job.prompt as string;
    const genReq: MusicGenerationRequest & { prompt: string } = {
      projectId: job.project_id,
      userId: job.user_id,
      prompt,
      genre: job.genre,
      mood: job.mood,
      bpm: job.bpm,
      durationSec: job.duration_sec,
      kind: job.kind as GenerationKind,
      instrumentalOnly: true,
      providerOptions: isResume
        ? { resumeTaskId: job.provider_prediction_id }
        : undefined,
      // Persist the provider task ID before polling so a dead process
      // leaves a resumable handle instead of an orphaned paid task.
      onSubmitted: async (providerPredictionId: string, model?: string) => {
        await supabase
          .from("music_generation_jobs")
          .update({
            provider_prediction_id: providerPredictionId,
            ...(model ? { provider_model: model } : {}),
            stage: "poll",
          })
          .eq("id", jobId);
      },
    };

    await supabase.from("music_generation_jobs").update({ status: "GENERATING", progress: 30, stage: "generate" }).eq("id", jobId);

    let result: ProviderGenerateResult;
    // Provider that actually produced the candidate (fallbacks replace it);
    // beat-QC regeneration reuses exactly this provider, once, no chain.
    let effectiveProvider: MusicGenerationProvider = provider;
    if (provider.generate) {
      try {
        result = await provider.generate(genReq);
      } catch (genErr) {
        const errType =
          genErr instanceof MusicGenerationError ? genErr.errorType : "PROVIDER_ERROR";
        // Fallback only on clearly pre-acceptance failures. TIMEOUT /
        // PROVIDER_ERROR on a sync generation may already be billed
        // (uncertainDelivery) — falling through would double-bill. A
        // resumed task must never fall back to a fresh submission either.
        const errDetails =
          genErr instanceof MusicGenerationError
            ? ((genErr.details || {}) as Record<string, unknown>)
            : {};
        const isFallbackable =
          !isResume &&
          genErr instanceof MusicGenerationError &&
          errDetails.uncertainDelivery !== true &&
          (errType === "AUTHENTICATION_ERROR" ||
            errType === "NOT_CONFIGURED" ||
            errType === "BILLING_REQUIRED" ||
            errType === "MODEL_UNAVAILABLE" ||
            errType === "RATE_LIMITED" ||
            errDetails.preSubmission === true);
        console.warn("[music-gen] primary generate failed", {
          provider: provider.name,
          errorType: errType,
          message: genErr instanceof Error ? genErr.message.slice(0, 200) : String(genErr),
          details:
            genErr instanceof MusicGenerationError ? genErr.details : undefined,
        });
        if (provider.name === "lyria") {
          console.warn(
            "[lyria-music]",
            JSON.stringify({
              event: "fallback",
              model: lyriaModel(),
              fallback_to: "elevenlabs",
              fallbackable: isFallbackable,
              reason: errType,
              message: genErr instanceof Error ? genErr.message.slice(0, 200) : String(genErr),
              details: genErr instanceof MusicGenerationError ? genErr.details : undefined,
            })
          );
        }

        const tryFallback = async (
          name: string,
          factory: () => MusicGenerationProvider,
          stage: string
        ): Promise<typeof result | null> => {
          if (!isFallbackable) return null;
          if (provider.name === name) return null;
          const fb = factory();
          if (!fb.generate) return null;
          console.warn(`[music-gen] falling back to ${name}`);
          await supabase
            .from("music_generation_jobs")
            .update({ provider: fb.name, stage })
            .eq("id", jobId);
          const fbResult = await fb.generate(genReq);
          effectiveProvider = fb;
          return fbResult;
        };

        // Chain: Daydream primary fails → ElevenLabs → Replicate (and the reverse order too)
        let fbResult =
          (await tryFallback(
            "elevenlabs",
            () => new ElevenLabsMusicProvider(),
            "generate_fallback_elevenlabs"
          ).catch((e) => {
            console.warn("[music-gen] ElevenLabs fallback failed", e instanceof Error ? e.message : e);
            return null;
          })) ||
          (await tryFallback(
            "daydream",
            () => new DaydreamMusicProvider(),
            "generate_fallback_daydream"
          ).catch((e) => {
            console.warn("[music-gen] Daydream fallback failed", e instanceof Error ? e.message : e);
            return null;
          }));

        if (
          !fbResult &&
          process.env.REPLICATE_API_TOKEN?.trim() &&
          process.env.MUSIC_GENERATION_FALLBACK_REPLICATE !== "0"
        ) {
          fbResult = await tryFallback(
            "replicate",
            () => new ReplicateMusicProvider(),
            "generate_fallback_replicate"
          ).catch((e) => {
            console.warn("[music-gen] Replicate fallback failed", e instanceof Error ? e.message : e);
            return null;
          });
        }

        if (!fbResult) throw genErr;
        result = fbResult;
      }
    } else {
      const submitted = await provider.submitPrediction(genReq);
      await supabase.from("music_generation_jobs").update({ provider_prediction_id: submitted.providerPredictionId }).eq("id", jobId);
      let poll = await provider.pollPrediction(submitted.providerPredictionId);
      for (let i = 0; i < 60; i++) {
        if (poll.status === "succeeded" || poll.status === "failed" || poll.status === "canceled") break;
        await new Promise((r) => setTimeout(r, 2500));
        poll = await provider.pollPrediction(submitted.providerPredictionId);
      }
      if (poll.status !== "succeeded" || !poll.outputUrl) {
        throw new MusicGenerationError("TIMEOUT", `Prediction ${poll.status}`, { provider: provider.name as MusicProviderName });
      }
      const file = await provider.downloadOutput(poll.outputUrl);
      result = {
        buffer: file.buffer,
        contentType: file.contentType,
        extension: file.extension,
        durationSec: job.duration_sec || 8,
        providerPredictionId: submitted.providerPredictionId,
        model: provider.name,
        outputUrl: poll.outputUrl,
      };
    }

    await supabase
      .from("music_generation_jobs")
      .update({
        status: "DOWNLOADING",
        progress: 70,
        stage: "download",
        provider_prediction_id: result.providerPredictionId,
        provider_model: result.model,
      })
      .eq("id", jobId);

    if (!result.buffer || result.buffer.length < 500) {
      throw new MusicGenerationError("AUDIO_VALIDATION_ERROR", "Audio buffer too small");
    }

    await supabase.from("music_generation_jobs").update({ status: "PROCESSING", progress: 80, stage: "beat_qc" }).eq("id", jobId);

    // --- Beat QC + candidate selection (Move 3) ---
    // Measure the candidate before storing it. On a hard failure (clipping,
    // silence, vocal leakage, wrong tempo/key, short) regenerate at most
    // ONCE inside this same job and keep the better candidate. Same job =
    // existing quota/daily caps/credit metering see one generation and the
    // user is never charged for the retry; worst-case provider spend is one
    // extra generation, only when QC proves the first is defective.
    // Kill switches: AP_BEAT_QC=0 (no QC), AP_BEAT_QC_REGEN=0 (QC, no spend).
    // No regeneration for variant B (already a second candidate), resumed
    // tasks, add-instrument/around-vocal layers (vocals expected), or mock.
    type PreparedBeat = {
      result: ProviderGenerateResult;
      originalBuf: Buffer;
      originalExt: string;
      originalCt: string;
      storeBuf: Buffer;
      storeExt: string;
      storeCt: string;
      qc: BeatQcReport | null;
    };
    const jobInputForQc =
      job.input_data && typeof job.input_data === "object"
        ? (job.input_data as Record<string, unknown>)
        : {};
    const qcTuning =
      jobInputForQc.beat_tuning && typeof jobInputForQc.beat_tuning === "object"
        ? (jobInputForQc.beat_tuning as Record<string, unknown>)
        : {};
    const qcPlan =
      jobInputForQc.plan && typeof jobInputForQc.plan === "object"
        ? (jobInputForQc.plan as Record<string, unknown>)
        : {};
    const qcExpectation = {
      requestedBpm: Number(job.bpm) || null,
      requestedKey:
        (typeof qcTuning.key === "string" && qcTuning.key) ||
        (typeof qcPlan.key === "string" && qcPlan.key) ||
        null,
      requestedDurationSec: Number(job.duration_sec) || null,
    };
    const beatQcEnabled = (process.env.AP_BEAT_QC || "").trim() !== "0";

    const prepareCandidate = async (
      candidate: ProviderGenerateResult
    ): Promise<PreparedBeat> => {
      // RoEx mix requires stereo WAV — convert generated MP3 at store time when ffmpeg is available
      const originalBuf = candidate.buffer;
      const originalExt = candidate.extension || "mp3";
      const originalCt = candidate.contentType || "audio/mpeg";
      let storeBuf = candidate.buffer;
      let storeExt = originalExt;
      let storeCt = originalCt;
      try {
        const { convertBufferToWav } = await import("@/lib/audio/convert-to-wav");
        const { ensureStereoWavForRoex, isWavBuffer } = await import("@/lib/audio/wav");
        if (!isWavBuffer(storeBuf)) {
          // 24-bit PCM: lib/audio/wav.ts + beat-detect decode 24-bit (incl. ffmpeg's extensible WAV header)
          let conv: { buffer: Buffer };
          try {
            conv = await convertBufferToWav(storeBuf, `generated.${storeExt}`, { bitDepth: 24 });
          } catch (conv24Err) {
            console.warn("[music-gen] 24-bit WAV convert failed; retrying 16-bit", conv24Err);
            conv = await convertBufferToWav(storeBuf, `generated.${storeExt}`);
          }
          storeBuf = ensureStereoWavForRoex(conv.buffer);
        } else {
          // Stereo 16/24-bit WAV passes through untouched; mono / >2ch become real stereo
          storeBuf = ensureStereoWavForRoex(storeBuf);
        }
        storeExt = "wav";
        storeCt = "audio/wav";
      } catch (convErr) {
        console.warn("[music-gen] beat WAV convert deferred", convErr);
        // keep original; produce will try again
        storeBuf = originalBuf;
        storeExt = originalExt;
        storeCt = originalCt;
      }
      let qc: BeatQcReport | null = null;
      if (beatQcEnabled && storeExt === "wav") {
        try {
          const { decodeWavStereo } = await import("@/lib/audio/wav");
          const pcm = decodeWavStereo(storeBuf);
          qc = analyzeBeatQc(pcm, qcExpectation);
        } catch (qcErr) {
          // QC must never lose a paid beat: record unavailable, spend nothing.
          console.warn("[music-gen] beat QC unavailable", qcErr);
          qc = null;
        }
      }
      return { result: candidate, originalBuf, originalExt, originalCt, storeBuf, storeExt, storeCt, qc };
    };

    const candidates: PreparedBeat[] = [await prepareCandidate(result)];
    let regenerationsUsed = 0;
    let regenError: string | null = null;
    const qcSpendAllowed =
      beatQcEnabled &&
      (process.env.AP_BEAT_QC_REGEN || "").trim() !== "0" &&
      !isResume &&
      ["preview", "full", "instrumental", "section_edit"].includes(String(job.kind)) &&
      !(Number(jobInputForQc.variant_index) > 0) &&
      effectiveProvider.name !== "mock" &&
      getMusicGenerationMode() === "provider";
    if (
      shouldRegenerateBeat({
        report: candidates[0].qc,
        regenerationsUsed,
        spendAllowed: qcSpendAllowed,
      })
    ) {
      regenerationsUsed += 1; // count the attempt before spending: cap is absolute
      try {
        await supabase
          .from("music_generation_jobs")
          .update({ progress: 82, stage: "beat_qc_regenerate" })
          .eq("id", jobId);
        logJob({
          event: "beat_qc_regenerate",
          generationJobId: jobId,
          provider: effectiveProvider.name,
          flags: candidates[0].qc?.flags.filter((f) => f.severity === "fail").map((f) => f.code),
          score: candidates[0].qc?.score,
        });
        const regenReq = {
          ...genReq,
          prompt: `${prompt}\n\n${beatRegenerationHint(candidates[0].qc!, qcExpectation)}`,
        };
        let regenResult: ProviderGenerateResult;
        if (effectiveProvider.generate) {
          // Single call to the provider that produced candidate 1 — no
          // fallback chain, so the extra spend is exactly one generation.
          regenResult = await effectiveProvider.generate(regenReq);
        } else {
          const submitted = await effectiveProvider.submitPrediction(regenReq);
          let poll = await effectiveProvider.pollPrediction(submitted.providerPredictionId);
          for (let i = 0; i < 60; i++) {
            if (poll.status === "succeeded" || poll.status === "failed" || poll.status === "canceled") break;
            await new Promise((r) => setTimeout(r, 2500));
            poll = await effectiveProvider.pollPrediction(submitted.providerPredictionId);
          }
          if (poll.status !== "succeeded" || !poll.outputUrl) {
            throw new MusicGenerationError("TIMEOUT", `Prediction ${poll.status}`, {
              provider: effectiveProvider.name as MusicProviderName,
            });
          }
          const file = await effectiveProvider.downloadOutput(poll.outputUrl);
          regenResult = {
            buffer: file.buffer,
            contentType: file.contentType,
            extension: file.extension,
            durationSec: job.duration_sec || result.durationSec || 8,
            providerPredictionId: submitted.providerPredictionId,
            model: effectiveProvider.name,
            outputUrl: poll.outputUrl,
          };
        }
        if (!regenResult.buffer || regenResult.buffer.length < 500) {
          throw new MusicGenerationError("AUDIO_VALIDATION_ERROR", "Regenerated audio buffer too small");
        }
        candidates.push(await prepareCandidate(regenResult));
      } catch (regenErr) {
        // A failed retry never fails the job or loses candidate 1.
        regenError = regenErr instanceof Error ? regenErr.message.slice(0, 200) : String(regenErr);
        console.warn("[music-gen] beat QC regeneration failed; keeping first candidate", regenError);
      }
    }
    const { chosen, chosenIndex } = selectBestBeatCandidate(candidates);
    result = chosen.result;
    const { originalBuf, originalExt, originalCt, storeBuf, storeExt, storeCt } = chosen;
    const beatQcMeta: Record<string, unknown> | null = beatQcEnabled
      ? {
          pass: chosen.qc ? chosen.qc.pass : null,
          // Still failing after the capped retry (or retry not allowed): keep
          // the best candidate and flag it instead of failing the song.
          flagged: chosen.qc ? !chosen.qc.pass : false,
          unavailable: !chosen.qc,
          score: chosen.qc?.score ?? null,
          flags: chosen.qc?.flags ?? [],
          metrics: chosen.qc?.metrics ?? null,
          candidates: candidates.map((c) => ({
            pass: c.qc ? c.qc.pass : null,
            score: c.qc?.score ?? null,
            fail_codes: c.qc?.flags.filter((f) => f.severity === "fail").map((f) => f.code) ?? [],
          })),
          chosen_index: chosenIndex,
          regenerations_used: regenerationsUsed,
          ...(regenError ? { regeneration_error: regenError } : {}),
        }
      : null;
    if (beatQcMeta) {
      logJob({
        event: "beat_qc",
        generationJobId: jobId,
        pass: beatQcMeta.pass,
        flagged: beatQcMeta.flagged,
        score: beatQcMeta.score,
        chosenIndex,
        regenerationsUsed,
      });
    }

    await supabase.from("music_generation_jobs").update({ status: "PROCESSING", progress: 85, stage: "store" }).eq("id", jobId);

    const storeBase = `generated-${job.kind}-${jobId.slice(0, 8)}`;
    const path = beatPath(job.user_id, job.project_id, `${storeBase}.${storeExt}`);
    await uploadBuffer(path, storeBuf, storeCt);

    // Keep the untouched provider original next to the stored beat (best effort, never fails the job)
    let originalPath: string | null = null;
    if (storeBuf !== originalBuf && !storeBuf.equals(originalBuf)) {
      try {
        const safeExt = /^[a-z0-9]{2,5}$/i.test(originalExt) ? originalExt.toLowerCase() : "bin";
        const origPath = beatPath(job.user_id, job.project_id, `${storeBase}-orig.${safeExt}`);
        await uploadBuffer(origPath, originalBuf, originalCt);
        originalPath = origPath;
      } catch (origErr) {
        console.warn("[music-gen] original beat upload skipped", origErr);
      }
    }

    // Daydream (and future providers): persist instrumental stems next to the mix
    const stemPaths: Record<string, string> = {};
    const resultMeta =
      result.metadata && typeof result.metadata === "object"
        ? (result.metadata as Record<string, unknown>)
        : {};
    const stemUrlsRaw = resultMeta.stemUrls;
    if (stemUrlsRaw && typeof stemUrlsRaw === "object") {
      await supabase
        .from("music_generation_jobs")
        .update({ stage: "store_stems", progress: 90 })
        .eq("id", jobId);
      for (const [stemName, stemUrl] of Object.entries(stemUrlsRaw as Record<string, unknown>)) {
        if (typeof stemUrl !== "string" || !stemUrl.startsWith("http")) continue;
        try {
          const sRes = await fetchWithTimeout(stemUrl, { redirect: "follow" }, PROVIDER_DOWNLOAD_TIMEOUT_MS);
          if (!sRes.ok) {
            console.warn("[music-gen] stem download failed", stemName, sRes.status);
            continue;
          }
          const sBuf = Buffer.from(await sRes.arrayBuffer());
          if (sBuf.length < 500) continue;
          const ct = (sRes.headers.get("content-type") || "").toLowerCase();
          const ext = ct.includes("flac")
            ? "flac"
            : ct.includes("wav")
              ? "wav"
              : ct.includes("mpeg") || ct.includes("mp3")
                ? "mp3"
                : "flac";
          const stemPath = beatPath(
            job.user_id,
            job.project_id,
            `stem-${stemName}-${jobId.slice(0, 8)}.${ext}`
          );
          await uploadBuffer(
            stemPath,
            sBuf,
            ct.includes("audio") ? ct.split(";")[0]! : `audio/${ext}`
          );
          stemPaths[stemName] = stemPath;
        } catch (stemErr) {
          console.warn("[music-gen] stem store skipped", stemName, stemErr);
        }
      }
    }

    const beatPayload = {
      project_id: job.project_id,
      audio_path: path,
      duration_ms: Math.round((result.durationSec || 8) * 1000),
      tempo: job.bpm,
      status: "ready",
      source: "ai",
      generation_prompt: prompt,
      metadata: {
        type: "INSTRUMENTAL",
        provider: (() => {
          // Reflect the provider that actually produced the audio (fallbacks keep job.provider updated too)
          if (typeof resultMeta.provider === "string" && resultMeta.provider) return resultMeta.provider;
          const prefix = String(result.model || "").split("/")[0];
          return ["elevenlabs", "daydream", "replicate", "mureka", "lyria", "mock"].includes(prefix)
            ? prefix
            : provider.name;
        })(),
        model: result.model,
        ...(typeof resultMeta.output_format === "string" ? { output_format: resultMeta.output_format } : {}),
        ...(resultMeta.provider === "lyria"
          ? {
              lyria_model: resultMeta.model,
              lyria_endpoint: resultMeta.endpoint,
              ...(typeof resultMeta.lyria_text === "string" ? { lyria_text: resultMeta.lyria_text } : {}),
              ...(resultMeta.lyria_structure !== undefined ? { lyria_structure: resultMeta.lyria_structure } : {}),
            }
          : {}),
        kind: job.kind,
        ...(beatQcMeta ? { beat_qc: beatQcMeta } : {}),
        music_generation_job_id: jobId,
        provider_prediction_id: result.providerPredictionId,
        ...(originalPath
          ? { original_path: originalPath, original_content_type: originalCt }
          : {}),
        ...(Object.keys(stemPaths).length
          ? {
              stems: stemPaths,
              stems_provider: provider.name,
              stems_ready: true,
            }
          : {}),
        ...(() => {
          const input =
            job.input_data && typeof job.input_data === "object"
              ? (job.input_data as Record<string, unknown>)
              : {};
          const plan = input.plan && typeof input.plan === "object" ? (input.plan as Record<string, unknown>) : {};
          const es =
            (typeof input.edit_section === "string" && input.edit_section) ||
            (typeof plan.editSection === "string" && plan.editSection) ||
            null;
          const tuning =
            input.beat_tuning && typeof input.beat_tuning === "object"
              ? (input.beat_tuning as Record<string, unknown>)
              : null;
          return {
            ...(es ? { edit_section: es, section_edit: true } : {}),
            ...(tuning ? { tuning } : {}),
          };
        })(),
      },
    };

    let beatId: string;
    const { data: beat, error: bErr } = await supabase.from("beats").insert(beatPayload).select().single();
    if (bErr) {
      const { data: fb, error: fbErr } = await supabase
        .from("beats")
        .insert({
          project_id: job.project_id,
          audio_path: path,
          duration_ms: beatPayload.duration_ms,
          status: "ready",
          metadata: beatPayload.metadata,
        })
        .select()
        .single();
      if (fbErr || !fb) throw fbErr || new Error("beat insert failed");
      beatId = fb.id;
    } else {
      beatId = beat.id;
    }

    // Add-instrument / AI layers: also create a recording_task track so Producer View can show them
    if (job.kind === "add_instrument") {
      const meta = (job.metadata || {}) as Record<string, unknown>;
      const inputMeta =
        job.input_data && typeof job.input_data === "object"
          ? (job.input_data as Record<string, unknown>)
          : {};
      const instrument = String(meta.instrument || inputMeta.instrument || "custom");
      const typeMap: Record<string, string> = {
        drums: "drums",
        bass: "bass",
        guitar: "guitar",
        keys: "keys",
        piano: "piano",
        percussion: "percussion",
        synth: "synth",
        strings: "strings",
        fx: "fx",
      };
      const taskType = typeMap[instrument] || "custom";
      try {
        const { data: newTask } = await supabase
          .from("recording_tasks")
          .insert({
            project_id: job.project_id,
            type: taskType,
            label: instrument.charAt(0).toUpperCase() + instrument.slice(1),
            required: false,
            status: "ready",
            track_fx: {},
            metadata: {
              source: "mureka_add_instrument",
              music_generation_job_id: jobId,
              instrument,
            },
          })
          .select("id")
          .single();
        if (newTask?.id) {
          await supabase.from("recordings").insert({
            task_id: newTask.id,
            project_id: job.project_id,
            audio_path: path,
            status: "ready",
            content_type: storeCt,
            metadata: { generated_by: "mureka", instrument },
          });
        }
      } catch (e) {
        console.warn("[music] add_instrument track insert skipped", e);
      }
    }

    await supabase
      .from("music_generation_jobs")
      .update({
        status: "COMPLETED",
        progress: 100,
        stage: "complete",
        audio_path: path,
        beat_id: beatId,
        duration_ms: Math.round(result.durationSec * 1000),
        provider_prediction_id: result.providerPredictionId,
        provider_model: result.model,
        completed_at: new Date().toISOString(),
        processing_ms: Date.now() - started,
      })
      .eq("id", jobId);

    {
      const input =
        job.input_data && typeof job.input_data === "object"
          ? (job.input_data as Record<string, unknown>)
          : {};
      const isVariant = Number(input.variant_index) > 0;
      if (isVariant) {
        // Variant B of the same user action: publish the beat but leave the
        // primary job's billing metadata untouched.
        await supabase
          .from("projects")
          .update({ status: "beat_ready" })
          .eq("id", job.project_id);
      } else {
        const { data: projRow } = await supabase
          .from("projects")
          .select("metadata")
          .eq("id", job.project_id)
          .maybeSingle();
        const prevMeta =
          projRow?.metadata && typeof projRow.metadata === "object"
            ? (projRow.metadata as Record<string, unknown>)
            : {};
        const billable = input.billable_generation === true;
        const freeSlot = input.free_beat_generation === true || (!billable && !input.billable_generation);
        const costUsd =
          typeof input.estimated_cost_usd === "number"
            ? input.estimated_cost_usd
            : estimateBeatCostUsd(Number(job.duration_sec) || result.durationSec || 60);
        const nextMeta: Record<string, unknown> = {
          ...prevMeta,
          free_beat_generation: freeSlot && !billable,
          free_beat_slot: freeSlot && !billable,
          beat_generation_billable: billable,
          // Billable beats are charged in AP Credits at generation time; the
          // USD COGS estimate must not be added again at session checkout.
          beat_paid_with_credits: billable,
          beat_cost_usd: billable ? costUsd : prevMeta.beat_cost_usd ?? 0,
          beat_duration_sec: result.durationSec || job.duration_sec,
        };
        await supabase
          .from("projects")
          .update({ status: "beat_ready", metadata: nextMeta })
          .eq("id", job.project_id);
      }
    }

    logJob({
      event: "completed",
      generationJobId: jobId,
      songId: job.project_id,
      provider: provider.name,
      model: result.model,
      providerPredictionId: result.providerPredictionId,
      processingTime: Date.now() - started,
    });
    return beatId;
  } catch (e) {
    const err =
      e instanceof MusicGenerationError
        ? e
        : new MusicGenerationError("PROVIDER_ERROR", e instanceof Error ? e.message : "Generation failed", {
            provider: provider.name as MusicProviderName,
          });
    logJob({ event: "failed", generationJobId: jobId, provider: provider.name, errorType: err.errorType });
    await supabase
      .from("music_generation_jobs")
      .update({
        status: "FAILED",
        error_type: err.errorType,
        error_message: publicErrorMessage(err.errorType),
        progress: 100,
        completed_at: new Date().toISOString(),
      })
      .eq("id", jobId);
    // Refund only a real debit for this exact action; provider charges are separate.
    const jobInput =
      job.input_data && typeof job.input_data === "object"
        ? (job.input_data as Record<string, unknown>)
        : {};
    const jobIsVariant = Number(jobInput.variant_index) > 0;
    try {
      await refundVerifiedBeatDebit(job);
    } catch (refundError) {
      console.error("[music-gen] failed beat refund needs reconciliation", jobId, refundError);
    }
    // Variant B shares the parent action: its failure must not fail the project
    // (the primary beat may already be ready or still generating). Likewise an
    // add-instrument / around-vocal layer failure must not fail the song.
    if (!jobIsVariant && job.kind !== "add_instrument" && job.kind !== "around_vocal") {
      await supabase.from("projects").update({ status: "failed" }).eq("id", job.project_id);
    }
    throw err;
  }
}

export async function getMusicGenerationJob(jobId: string, userId: string) {
  await reapStaleMusicJobs({ userId, limit: 5 }).catch(() => undefined);
  const supabase = createServiceClient();
  const { data: job } = await supabase
    .from("music_generation_jobs")
    .select("*")
    .eq("id", jobId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!job) throw new MusicGenerationError("NOT_FOUND", "Job not found");

  const result: GeneratedMusicAsset | null =
    job.status === "COMPLETED" && job.audio_path
      ? {
          assetId: job.beat_id || job.id,
          projectId: job.project_id,
          type: "INSTRUMENTAL",
          audioPath: job.audio_path,
          durationMs: job.duration_ms,
          provider: job.provider,
          model: job.provider_model,
          status: "COMPLETED",
          kind: job.kind,
          metadata: { jobId: job.id },
        }
      : null;

  return {
    jobId: job.id,
    status: job.status as MusicJobStatus,
    progress: job.progress,
    kind: job.kind,
    provider: job.provider,
    errorType: job.error_type,
    error: job.error_message,
    result,
  };
}

export { publicErrorMessage, sanitizeClientErrorMessage, publicBeatLimitMessage, MusicGenerationError };

