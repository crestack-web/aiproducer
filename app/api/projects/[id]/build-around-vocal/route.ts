/**
 * Build Around My Vocal — Mureka accompaniment from an artist vocal take.
 * Explicit user action only. Does not replace the original vocal on the timeline.
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { MusicGenerationError, publicErrorMessage } from "@/lib/music-generation/types";
import { murekaSubmitAroundVocal } from "@/lib/music-generation/mureka-provider";
import { buildInstrumentalPrompt } from "@/lib/music-generation/producer-spec";
import { isMurekaConfigured } from "@/lib/music-generation/mureka-client";
import { createSignedDownloadUrl } from "@/lib/storage";
import { assertDailyProviderCap } from "@/lib/provider-spend-guard";

export const runtime = "nodejs";
export const maxDuration = 120;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, ctx: Ctx) {
  try {
    const { user, error: authError } = await requireUser();
    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { id: projectId } = await ctx.params;
    if (!isMurekaConfigured()) {
      return NextResponse.json(
        { error: "This feature is not available right now." },
        { status: 503 }
      );
    }

    const service = createServiceClient();
    const { data: project } = await service
      .from("projects")
      .select("id, user_id, genre, mood, tempo, prompt, metadata")
      .eq("id", projectId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (!project) return NextResponse.json({ error: "Project not found" }, { status: 404 });

    const body = await req.json().catch(() => ({} as Record<string, unknown>));
    const recordingPath = typeof body.recording_path === "string" ? body.recording_path : null;
    const recordingId = typeof body.recording_id === "string" ? body.recording_id : null;

    // A client-supplied path is only honored inside this user's own project
    // prefix. Previously any storage path was signed, downloaded, and sent
    // to the provider — another artist's vocal included.
    let audioPath: string | null = null;
    if (recordingPath) {
      const prefix = `users/${user.id}/projects/${projectId}/`;
      if (!recordingPath.startsWith(prefix) || recordingPath.includes("..")) {
        return NextResponse.json({ error: "Recording not found" }, { status: 404 });
      }
      audioPath = recordingPath;
    }
    if (!audioPath && recordingId) {
      const { data: rec } = await service
        .from("recordings")
        .select("audio_path, project_id")
        .eq("id", recordingId)
        .maybeSingle();
      if (!rec || rec.project_id !== projectId) {
        return NextResponse.json({ error: "Recording not found" }, { status: 404 });
      }
      audioPath = rec.audio_path;
    }
    if (!audioPath) {
      return NextResponse.json(
        { error: "Provide recording_id or recording_path of your vocal take." },
        { status: 400 }
      );
    }

    // Idempotency: one active around_vocal job per project
    const { data: existing } = await service
      .from("music_generation_jobs")
      .select("id, status")
      .eq("project_id", projectId)
      .eq("kind", "around_vocal")
      .in("status", ["CREATED", "SUBMITTING", "GENERATING", "DOWNLOADING", "PROCESSING"])
      .maybeSingle();
    if (existing) {
      return NextResponse.json({
        jobId: existing.id,
        status: existing.status,
        deduped: true,
        message: "A Build Around My Vocal job is already running for this song.",
      });
    }

    // Cost guard: this paid provider call sits outside beat quota/credits.
    const cap = await assertDailyProviderCap(service, {
      userId: user.id,
      kind: "around_vocal",
      envName: "AP_AROUND_VOCAL_DAILY_CAP",
      defaultCap: 5,
      label: "Build Around My Vocal",
    });
    if (!cap.ok) {
      return NextResponse.json({ error: cap.error }, { status: cap.status });
    }

    // Load vocal bytes via signed URL
    const signedUrl = await createSignedDownloadUrl(audioPath, 300);
    if (!signedUrl) {
      return NextResponse.json({ error: "Could not read vocal audio" }, { status: 500 });
    }
    const audioRes = await fetch(signedUrl);
    if (!audioRes.ok) {
      return NextResponse.json({ error: "Could not download vocal audio" }, { status: 500 });
    }
    const vocalBuffer = Buffer.from(await audioRes.arrayBuffer());

    const prompt = buildInstrumentalPrompt({
      genre: project.genre,
      mood: project.mood,
      bpm: project.tempo ? Number(project.tempo) : null,
      artistDirection:
        typeof body.direction === "string"
          ? body.direction
          : "Build a full production around this artist vocal. Keep midrange open. Strong groove.",
      vocalSpace: true,
      commercial: true,
    });

    // Record the attempt BEFORE submitting: the daily cap counts job rows,
    // and a billed provider task must never be orphaned by an insert failure.
    const { data: job, error } = await service
      .from("music_generation_jobs")
      .insert({
        project_id: projectId,
        user_id: user.id,
        status: "SUBMITTING",
        kind: "around_vocal",
        provider: "mureka",
        prompt,
        genre: project.genre,
        mood: project.mood,
        bpm: project.tempo ? Number(project.tempo) : null,
        input_data: {
          source_recording_path: audioPath,
          source_recording_id: recordingId,
        },
      })
      .select("id, status")
      .single();

    if (error || !job) {
      console.error("[build-around-vocal] insert failed", error);
      return NextResponse.json({ error: "Could not create generation job" }, { status: 500 });
    }

    let submitted;
    try {
      submitted = await murekaSubmitAroundVocal({
        vocalBuffer,
        filename: "vocal.mp3",
        prompt,
      });
    } catch (e) {
      await service
        .from("music_generation_jobs")
        .update({ status: "FAILED", error_message: "provider submit failed" })
        .eq("id", job.id);
      throw e;
    }

    const { error: upErr } = await service
      .from("music_generation_jobs")
      .update({
        status: "GENERATING",
        provider_prediction_id: submitted.providerPredictionId,
        provider_model: submitted.model,
        input_data: {
          ...submitted.metadata,
          source_recording_path: audioPath,
          source_recording_id: recordingId,
        },
      })
      .eq("id", job.id);
    if (upErr) {
      console.error("[build-around-vocal] could not record provider task", upErr.message, {
        jobId: job.id,
        providerPredictionId: submitted.providerPredictionId,
      });
    }
    job.status = "GENERATING";

    return NextResponse.json({
      jobId: job.id,
      status: job.status,
      message: "Building a production around your vocal…",
    });
  } catch (e) {
    if (e instanceof MusicGenerationError) {
      return NextResponse.json(
        { error: publicErrorMessage(e.errorType), errorType: e.errorType },
        { status: e.errorType === "UNAUTHORIZED" ? 401 : 502 }
      );
    }
    console.error("[build-around-vocal]", e);
    return NextResponse.json(
      { error: "Could not build around vocal. Please try again." },
      { status: 500 }
    );
  }
}
