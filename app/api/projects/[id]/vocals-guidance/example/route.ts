/**
 * POST /api/projects/:id/vocals-guidance/example  { part }
 *
 * Generates (once per part per project) a short acapella example vocal with
 * Lyria so the artist can hear what each guidance part sounds like. Cached
 * in R2 + project metadata; repeat plays are free. Paid provider call sits
 * outside beat quota, so it is daily-capped like add-instrument/choir and
 * the attempt job row is inserted before submission.
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { assertDailyProviderCap } from "@/lib/provider-spend-guard";
import { LyriaMusicProvider } from "@/lib/music-generation/lyria-provider";
import { createSignedDownloadUrl, uploadBuffer } from "@/lib/storage";
import { VOCAL_GUIDANCE_PARTS, type VocalGuidancePart } from "@/lib/vocals-guidance/prompt";
import { buildExampleVocalPrompt } from "@/lib/vocals-guidance/example";

export const runtime = "nodejs";
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, ctx: Ctx) {
  const { id: projectId } = await ctx.params;
  const { user, supabase, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => ({}))) as { part?: unknown };
  const part = body.part as VocalGuidancePart;
  if (!VOCAL_GUIDANCE_PARTS.includes(part)) {
    return NextResponse.json({ error: "Unknown vocal part" }, { status: 400 });
  }

  const { data: project, error: pErr } = await supabase
    .from("projects")
    .select("id, user_id, genre, mood, tempo, metadata")
    .eq("id", projectId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (pErr || !project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const meta =
    project.metadata && typeof project.metadata === "object"
      ? (project.metadata as Record<string, unknown>)
      : {};
  const examples =
    meta.vocals_guidance_examples && typeof meta.vocals_guidance_examples === "object"
      ? (meta.vocals_guidance_examples as Record<string, unknown>)
      : {};
  const cachedEntry = examples[part] as { path?: unknown } | undefined;
  const prefix = `users/${user.id}/projects/${projectId}/vocals-guidance/`;
  if (
    cachedEntry &&
    typeof cachedEntry.path === "string" &&
    cachedEntry.path.startsWith(prefix) &&
    !cachedEntry.path.includes("..")
  ) {
    const url = await createSignedDownloadUrl(cachedEntry.path, 3600);
    return NextResponse.json({ part, url, cached: true });
  }

  const service = createServiceClient();
  const cap = await assertDailyProviderCap(service, {
    userId: user.id,
    kind: "vocals_example",
    envName: "AP_VOCALS_EXAMPLE_DAILY_CAP",
    defaultCap: 10,
    label: "Example vocals",
  });
  if (!cap.ok) {
    return NextResponse.json({ error: cap.error }, { status: cap.status });
  }

  const bpm = project.tempo ? Number(project.tempo) : null;
  const prompt = buildExampleVocalPrompt({
    part,
    genre: (project.genre as string) || null,
    mood: (project.mood as string) || null,
    bpm: bpm && Number.isFinite(bpm) ? bpm : null,
  });

  const { data: job, error: jobErr } = await service
    .from("music_generation_jobs")
    .insert({
      project_id: projectId,
      user_id: user.id,
      status: "SUBMITTING",
      kind: "vocals_example",
      provider: "lyria",
      prompt,
      genre: project.genre,
      mood: project.mood,
      bpm: bpm && Number.isFinite(bpm) ? bpm : null,
      input_data: { part },
    })
    .select("id")
    .single();
  if (jobErr || !job) {
    console.error("[vocals-example] job insert failed", jobErr);
    return NextResponse.json({ error: "Could not start example generation" }, { status: 500 });
  }

  try {
    const result = await new LyriaMusicProvider().generate({
      projectId,
      userId: user.id,
      prompt,
      lyriaPromptOverride: prompt,
      durationSec: 15,
      kind: "preview",
      genre: (project.genre as string) || undefined,
      mood: (project.mood as string) || undefined,
      bpm: bpm && Number.isFinite(bpm) ? bpm : undefined,
    });

    const path = `${prefix}${part}-${Date.now()}.${result.extension}`;
    await uploadBuffer(path, result.buffer, result.contentType);

    await service
      .from("projects")
      .update({
        metadata: {
          ...meta,
          vocals_guidance_examples: {
            ...examples,
            [part]: { path, generated_at: new Date().toISOString(), model: result.model },
          },
        },
      })
      .eq("id", projectId);
    await service.from("music_generation_jobs").update({ status: "COMPLETED" }).eq("id", job.id);

    const url = await createSignedDownloadUrl(path, 3600);
    return NextResponse.json({ part, url, cached: false, durationSec: result.durationSec });
  } catch (e) {
    await service
      .from("music_generation_jobs")
      .update({ status: "FAILED", error_message: "example vocal generation failed" })
      .eq("id", job.id);
    console.error("[vocals-example] generation failed", e);
    return NextResponse.json(
      { error: "Could not create the example vocal. Please try again." },
      { status: 502 }
    );
  }
}
