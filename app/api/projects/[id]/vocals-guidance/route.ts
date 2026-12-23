/**
 * GET /api/projects/:id/vocals-guidance
 * Vocal guidance for the Booth/Studio recording flow: how to record each
 * vocal part (lead, doubles, harmonies, ad-libs, background). Generated via
 * a text model (Mistral) when configured; otherwise falls back to the
 * static coaching copy. Cached on the project metadata.
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { generateVocalsGuidance } from "@/lib/vocals-guidance/generate";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const { id: projectId } = await ctx.params;
  const { user, supabase, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: project, error: pErr } = await supabase
    .from("projects")
    .select("id, user_id, title, genre, mood, metadata")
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

  const cached = meta.vocals_guidance;
  // Only model-generated guidance is cached. Static fallback must not be
  // pinned forever (it was, when generation silently failed), so a static
  // or legacy cache entry regenerates on the next open.
  if (
    cached &&
    typeof cached === "object" &&
    meta.vocals_guidance_source === "model"
  ) {
    return NextResponse.json({ parts: cached, cached: true, source: "cached" });
  }

  const result = await generateVocalsGuidance({
    title: (project.title as string) || null,
    genre: (project.genre as string) || null,
    mood: (project.mood as string) || null,
  });

  if (result.source === "model") {
    const nextMeta = {
      ...meta,
      vocals_guidance: result.parts,
      vocals_guidance_source: result.source,
      vocals_guidance_generated_at: new Date().toISOString(),
    };
    await createServiceClient()
      .from("projects")
      .update({ metadata: nextMeta })
      .eq("id", projectId);
  }

  return NextResponse.json({ parts: result.parts, cached: false, source: result.source });
}
