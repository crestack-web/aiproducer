/** Standard vocal examples: one durable generation per part, shared across users.
 * Auth + project ownership remain mandatory. Private user vocals are never shared.
 * Durable claims intentionally survive failures to prevent uncertain paid retries.
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { assertDailyProviderCap } from "@/lib/provider-spend-guard";
import { LyriaMusicProvider } from "@/lib/music-generation/lyria-provider";
import { createSignedDownloadUrl, uploadBuffer, sharedStorageObjectExists, claimSharedStorageObject } from "@/lib/storage";
import { getSharedExample } from "@/lib/vocals-guidance/shared-example";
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

  const service = createServiceClient();
  try {
    const example = await getSharedExample(part, {
      exists: sharedStorageObjectExists,
      claim: claimSharedStorageObject,
      prepare: async () => {
        const cap = await assertDailyProviderCap(service, {
          userId: user.id, kind: "vocals_example",
          envName: "AP_VOCALS_EXAMPLE_DAILY_CAP", defaultCap: 10, label: "Example vocals",
        });
        if (!cap.ok) throw new Error(cap.error);
      },
      generate: async (path) => {
        // Neutral stock performance, not this user's genre, lyrics or recording.
        const prompt = buildExampleVocalPrompt({ part });
        const { data: job, error: jobErr } = await service.from("music_generation_jobs")
          .insert({ project_id: projectId, user_id: user.id, status: "SUBMITTING",
            kind: "vocals_example", provider: "lyria", prompt, input_data: { part, shared: true } })
          .select("id").single();
        if (jobErr || !job) throw new Error("Could not start example generation");
        try {
          const result = await new LyriaMusicProvider().generate({
            projectId, userId: user.id, prompt, lyriaPromptOverride: prompt,
            durationSec: 15, kind: "preview",
          });
          // Fixed durable path with the real MIME type; no project metadata write.
          await uploadBuffer(path, result.buffer, result.contentType);
          await service.from("music_generation_jobs").update({ status: "COMPLETED" }).eq("id", job.id);
        } catch (error) {
          await service.from("music_generation_jobs")
            .update({ status: "FAILED", error_message: "shared example generation needs review" }).eq("id", job.id);
          throw error;
        }
      },
    });
    if (!example) {
      return NextResponse.json({ pending: true, error: "This shared example is being prepared. Try playback again later." },
        { status: 202, headers: { "Cache-Control": "no-store", "Retry-After": "5" } });
    }
    const url = await createSignedDownloadUrl(example.path, 900);
    return NextResponse.json({ part, url, cached: example.cached }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[vocals-example] shared example unavailable", error);
    return NextResponse.json({ error: "The shared example is unavailable. No automatic regeneration will be attempted." }, { status: 503 });
  }
}
