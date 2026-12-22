/**
 * Add Instrument — Mureka complementary track (drums, bass, guitar, …).
 * Explicit user action only. One request per click.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { MusicGenerationError, publicErrorMessage } from "@/lib/music-generation/types";
import { murekaSubmitAddInstrument } from "@/lib/music-generation/mureka-provider";
import { buildAddInstrumentPrompt } from "@/lib/music-generation/producer-spec";
import { isMurekaConfigured } from "@/lib/music-generation/mureka-client";
import { assertDailyProviderCap } from "@/lib/provider-spend-guard";

export const runtime = "nodejs";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

const Body = z.object({
  instrument: z
    .enum(["drums", "bass", "guitar", "keys", "piano", "percussion", "synth", "strings", "fx"])
    .default("guitar"),
  direction: z.string().max(500).optional(),
});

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

    const parsed = Body.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid instrument request" }, { status: 400 });
    }
    const { instrument, direction } = parsed.data;

    const service = createServiceClient();
    const { data: project } = await service
      .from("projects")
      .select("id, user_id, genre, mood, tempo, prompt")
      .eq("id", projectId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (!project) return NextResponse.json({ error: "Project not found" }, { status: 404 });

    const { data: inflight } = await service
      .from("music_generation_jobs")
      .select("id, status")
      .eq("project_id", projectId)
      .eq("kind", "add_instrument")
      .in("status", ["CREATED", "SUBMITTING", "GENERATING", "DOWNLOADING", "PROCESSING"])
      .maybeSingle();
    if (inflight) {
      return NextResponse.json({
        jobId: inflight.id,
        status: inflight.status,
        deduped: true,
        message: "An instrument generation is already running for this song.",
      });
    }

    // Cost guard: this paid provider call sits outside beat quota/credits.
    const cap = await assertDailyProviderCap(service, {
      userId: user.id,
      kind: "add_instrument",
      envName: "AP_ADD_INSTRUMENT_DAILY_CAP",
      defaultCap: 10,
      label: "Add Instrument",
    });
    if (!cap.ok) {
      return NextResponse.json({ error: cap.error }, { status: cap.status });
    }

    const prompt = buildAddInstrumentPrompt(instrument, {
      genre: project.genre,
      mood: project.mood,
      bpm: project.tempo ? Number(project.tempo) : null,
      artistDirection: direction || undefined,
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
        kind: "add_instrument",
        provider: "mureka",
        prompt,
        genre: project.genre,
        mood: project.mood,
        bpm: project.tempo ? Number(project.tempo) : null,
        input_data: { instrument },
      })
      .select("id, status")
      .single();

    if (error || !job) {
      console.error("[add-instrument] insert failed", error);
      return NextResponse.json({ error: "Could not create generation job" }, { status: 500 });
    }

    let submitted;
    try {
      submitted = await murekaSubmitAddInstrument({
        prompt,
        trackType: "instrument",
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
        input_data: { ...submitted.metadata, instrument },
      })
      .eq("id", job.id);
    if (upErr) {
      console.error("[add-instrument] could not record provider task", upErr.message, {
        jobId: job.id,
        providerPredictionId: submitted.providerPredictionId,
      });
    }
    job.status = "GENERATING";

    return NextResponse.json({
      jobId: job.id,
      status: job.status,
      instrument,
      message: `Adding ${instrument}…`,
    });
  } catch (e) {
    if (e instanceof MusicGenerationError) {
      return NextResponse.json(
        { error: publicErrorMessage(e.errorType), errorType: e.errorType },
        { status: e.errorType === "UNAUTHORIZED" ? 401 : 502 }
      );
    }
    console.error("[add-instrument]", e);
    return NextResponse.json(
      { error: "Could not add instrument. Please try again." },
      { status: 500 }
    );
  }
}
