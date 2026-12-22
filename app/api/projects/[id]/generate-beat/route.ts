import { after, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import {
  enqueueMusicGeneration,
  getMusicGenerationJob,
  tickMusicGenerationJob,
  MusicGenerationError,
  publicErrorMessage,
  publicBeatLimitMessage,
} from "@/lib/music-generation/service";

// Lyria 3.5 can take up to a few minutes per beat (plus a possible ElevenLabs fallback):
// give the function room so the fallback can still run before the platform cuts it off.
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

const BodySchema = z.object({
  genre: z.string().max(60).optional(),
  genreSecondary: z.string().max(60).optional(),
  genreBlend: z.number().int().min(0).max(100).optional(),
  mood: z.string().max(60).optional(),
  tempo: z.number().int().min(40).max(200).optional(),
  key: z.string().max(24).optional(),
  structure: z.string().max(280).optional(),
  prompt: z.string().max(2000).optional(),
  energy: z.string().max(40).optional(),
  instrumentation: z.string().max(120).optional(),
  groove: z.string().max(60).optional(),
  drumDensity: z.string().max(40).optional(),
  brightness: z.string().max(40).optional(),
  avoid: z.string().max(240).optional(),
  referenceStyle: z.string().max(120).optional(),
  /** Accept billable generation when free sequential slot is locked */
  billable: z.boolean().optional(),
  forceBillable: z.boolean().optional(),
  /** AI section tweak: intro | verse | chorus | bridge | outro | full */
  editSection: z.string().max(40).optional(),
  length_ms: z.number().int().min(3000).max(240000).optional(),
  duration_sec: z.number().int().min(5).max(240).optional(),
  kind: z.enum(["preview", "full"]).optional(),
  idempotencyKey: z.string().max(200).optional(),
});

export async function POST(req: Request, ctx: Ctx) {
  const { id: projectId } = await ctx.params;
  const { user, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const kind = parsed.data.kind || "full";
  const durationSec = parsed.data.duration_sec
    ? parsed.data.duration_sec
    : parsed.data.length_ms
      ? Math.round(parsed.data.length_ms / 1000)
      : kind === "full"
        ? Number(process.env.MUSIC_FULL_DURATION_SEC || 30)
        : Number(process.env.MUSIC_PREVIEW_DURATION_SEC || 12);

  const service = createServiceClient();
  let jobStarted = false;

  try {
    const enqueued = await enqueueMusicGeneration({
      projectId,
      userId: user.id,
      genre: parsed.data.genre,
      genreSecondary: parsed.data.genreSecondary,
      genreBlend: parsed.data.genreBlend,
      mood: parsed.data.mood,
      bpm: parsed.data.tempo,
      key: parsed.data.key,
      structure: parsed.data.structure,
      prompt: parsed.data.prompt,
      energy: parsed.data.energy,
      instrumentation: parsed.data.instrumentation,
      groove: parsed.data.groove,
      drumDensity: parsed.data.drumDensity,
      brightness: parsed.data.brightness,
      avoid: parsed.data.avoid,
      referenceStyle: parsed.data.referenceStyle,
      durationSec,
      kind,
      instrumentalOnly: true,
      forceBillable: Boolean(parsed.data.billable || parsed.data.forceBillable),
      editSection: parsed.data.editSection,
      idempotencyKey:
        parsed.data.idempotencyKey ||
        (parsed.data.editSection
          ? `beat-edit:${user.id}:${projectId}:${parsed.data.editSection}:${Date.now()}`
          : `beat:${user.id}:${projectId}:${kind}`),
    });

    // Only mark the project as generating once a job actually exists. A limit
    // or credit rejection must leave the project in its previous state instead
    // of leaving a failed/orphaned draft behind.
    jobStarted = true;
    await service
      .from("projects")
      .update({ status: "generating_beat" })
      .eq("id", projectId)
      .eq("user_id", user.id);

    // Dual options: second arrangement (same user action, no extra quota hit)
    if (kind === "full" || kind === "preview") {
      const basePrompt = parsed.data.prompt || "";
      after(async () => {
      await enqueueMusicGeneration({
        projectId,
        userId: user.id,
        genre: parsed.data.genre,
        genreSecondary: parsed.data.genreSecondary,
        genreBlend: parsed.data.genreBlend,
        mood: parsed.data.mood,
        bpm: parsed.data.tempo,
        key: parsed.data.key,
        structure: parsed.data.structure,
        prompt: `${basePrompt} Variation B — alternate arrangement, different melodic motif, same genre and energy.`.trim(),
        energy: parsed.data.energy,
        instrumentation: parsed.data.instrumentation,
        groove: parsed.data.groove,
        drumDensity: parsed.data.drumDensity,
        brightness: parsed.data.brightness,
        avoid: parsed.data.avoid,
        referenceStyle: parsed.data.referenceStyle,
        kind,
        durationSec,
        skipQuotaCheck: true,
        variantIndex: 1,
        idempotencyKey: `beat-b:${enqueued.jobId}`,
      })
        .then(async (b) => {
          try {
            await tickMusicGenerationJob(b.jobId);
          } catch {
            /* job row holds error */
          }
        })
        .catch((e) => console.warn("[generate-beat] variant B failed to enqueue", e));
      });
    }

    // Drive the job to completion (or failure) within this request.
    // Mock is instant; provider mode may need a few polls.
    let job = await getMusicGenerationJob(enqueued.jobId, user.id);
    const terminal = new Set(["COMPLETED", "FAILED", "CANCELLED"]);

    for (let i = 0; i < 24 && !terminal.has(job.status); i++) {
      try {
        await tickMusicGenerationJob(enqueued.jobId);
      } catch {
        // recorded on job row
      }
      job = await getMusicGenerationJob(enqueued.jobId, user.id);
      if (terminal.has(job.status)) break;
      await new Promise((r) => setTimeout(r, 1500));
    }

    if (job.status === "FAILED") {
      return NextResponse.json(
        {
          error: publicErrorMessage((job.errorType as never) || "PROVIDER_ERROR"),
          errorType: job.errorType,
          job_id: job.jobId,
          status: job.status,
        },
        {
          status:
            job.errorType === "BILLING_REQUIRED"
              ? 503
              : job.errorType === "AUTHENTICATION_ERROR"
                ? 502
                : 500,
        }
      );
    }

    if (job.status !== "COMPLETED" || !job.result) {
      // Still running — client should land on project page and poll
      return NextResponse.json({
        job_id: job.jobId,
        status: "processing",
        beat: null,
        music_job: job,
        message: "Beat is still generating. Open the project to wait for it.",
      });
    }

    return NextResponse.json({
      job_id: job.jobId,
      status: "complete",
      beat: {
        id: job.result.assetId,
        audio_path: job.result.audioPath,
        duration_ms: job.result.durationMs,
        status: "ready",
      },
      music_job: job,
    });
  } catch (e) {
    // Best-effort status update — do not fail the error response if this throws.
    // Only a generation that actually started should be marked failed.
    if (jobStarted) {
      try {
        await service
          .from("projects")
          .update({ status: "failed" })
          .eq("id", projectId)
          .eq("user_id", user.id);
      } catch {
        /* ignore */
      }
    }

    if (e instanceof MusicGenerationError) {
      const details = (e.details || {}) as Record<string, unknown>;
      const limitCode =
        typeof details.code === "string" ? details.code : undefined;
      // Safe client fields only — no provider / key material
      const publicDetails =
        e.errorType === "LIMIT_EXCEEDED"
          ? {
              code: limitCode || "BEAT_GEN_LIMIT",
              estimatedCostUsd:
                typeof details.estimatedCostUsd === "number"
                  ? details.estimatedCostUsd
                  : undefined,
              canBillable: details.canBillable === true,
              canSubscribe: details.canSubscribe === true,
              freeMaxDurationSec:
                typeof details.freeMaxDurationSec === "number"
                  ? details.freeMaxDurationSec
                  : undefined,
              requestedSec:
                typeof details.requestedSec === "number"
                  ? details.requestedSec
                  : undefined,
              upgradePath:
                typeof details.upgradePath === "string"
                  ? details.upgradePath
                  : undefined,
              needsCredits: details.needsCredits === true,
              cost:
                typeof details.cost === "number" ? details.cost : undefined,
              balance:
                typeof details.balance === "number"
                  ? details.balance
                  : undefined,
            }
          : undefined;
      const errorText =
        e.errorType === "LIMIT_EXCEEDED"
          ? publicBeatLimitMessage(limitCode, {
              freeMaxSec:
                typeof details.freeMaxDurationSec === "number"
                  ? details.freeMaxDurationSec
                  : undefined,
              estimatedCostUsd:
                typeof details.estimatedCostUsd === "number"
                  ? details.estimatedCostUsd
                  : undefined,
              creditCost:
                typeof details.cost === "number" ? details.cost : undefined,
              balance:
                typeof details.balance === "number"
                  ? details.balance
                  : undefined,
            })
          : publicErrorMessage(e.errorType);
      return NextResponse.json(
        {
          error: errorText,
          errorType: e.errorType,
          code:
            e.errorType === "LIMIT_EXCEEDED"
              ? limitCode || "BEAT_GEN_LIMIT"
              : e.errorType === "RATE_LIMITED"
                ? "RATE_LIMITED"
                : undefined,
          details: publicDetails,
        },
        {
          status:
            e.errorType === "BILLING_REQUIRED"
              ? 503
              : e.errorType === "LIMIT_EXCEEDED" || e.errorType === "RATE_LIMITED"
                ? 429
                : e.errorType === "UNAUTHORIZED"
                  ? 403
                  : e.errorType === "AUTHENTICATION_ERROR"
                    ? 502
                    : 500,
        }
      );
    }
    const msg = e instanceof Error ? e.message : "Beat generation failed";
    console.error("generate-beat", msg);
    return NextResponse.json(
      { error: "Beat generation failed. Please try again." },
      { status: 500 }
    );
  }
}
