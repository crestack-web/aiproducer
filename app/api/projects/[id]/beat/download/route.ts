import { NextResponse } from "next/server";
import { resolveChargeCurrency, usdToChargeMajor } from "@/lib/whop";
import { requireUser } from "@/lib/auth";
import { downloadStorageObject } from "@/lib/storage";
import { createServiceClient } from "@/lib/supabase/server";
import { assertCommercialDownloadAccess } from "@/lib/entitlements";
import { getActiveBeatInfo } from "@/lib/beats/active-beat";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/projects/:id/beat/download
 * Streams the beat as an attachment so mobile browsers download instead of opening a player.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { id: projectId } = await ctx.params;
  const { user, supabase, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: project } = await supabase
    .from("projects")
    .select("id, title")
    .eq("id", projectId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Free beat may be listened to in-app; commercial file download requires unlock / plan / paid session
  const url = new URL(_req.url);
  const preview = url.searchParams.get("preview") === "1" || url.searchParams.get("stream") === "1";
  // The user's own uploaded beat is theirs: never paywall downloading it back.
  const ownBeat = preview
    ? false
    : (await getActiveBeatInfo(createServiceClient(), projectId, null)).isUserUpload;
  const access = preview || ownBeat
    ? { ok: true }
    : await assertCommercialDownloadAccess(user.id, projectId, {
        email: user.email,
        scope: "beat",
      });
  if (!access.ok) {
    // Surface beat cost so the UI can offer a direct checkout
    const service = createServiceClient();
    const { data: proj } = await service
      .from("projects")
      .select("metadata")
      .eq("id", projectId)
      .maybeSingle();
    const meta = ((proj?.metadata || {}) as Record<string, unknown>) || {};
    let beatCost = Number(meta.beat_cost_usd);
    if (!Number.isFinite(beatCost) || beatCost <= 0) {
      const dur = Number(meta.beat_duration_sec || meta.duration_sec);
      beatCost = Number.isFinite(dur) && dur > 0
        ? Math.max(0.25, Math.round((dur / 120) * 100) / 100)
        : 0.5;
    }
    return NextResponse.json(
      {
        error: access.message || "Pay for this beat to download it.",
        code: "PAYMENT_REQUIRED",
        reason: access.reason,
        beatCostUsd: Math.round(beatCost * 100) / 100,
        currency: resolveChargeCurrency(_req),
        chargeMajor: usdToChargeMajor(Math.round(beatCost * 100) / 100, resolveChargeCurrency(_req)),
        canPayBeat: true,
      },
      { status: 402 }
    );
  }

  const service = createServiceClient();
  const { data: beat } = await service
    .from("beats")
    .select("audio_path, metadata, source")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!beat?.audio_path) {
    return NextResponse.json({ error: "No beat file" }, { status: 404 });
  }

  let buf: Buffer;
  try {
    buf = await downloadStorageObject(beat.audio_path);
  } catch (e) {
    console.error("[beat-download]", e);
    return NextResponse.json({ error: "Could not read beat file" }, { status: 500 });
  }

  const path = String(beat.audio_path);
  const extMatch = path.match(/\.([a-z0-9]+)$/i);
  const ext = (extMatch?.[1] || "mp3").toLowerCase();
  const contentType =
    ext === "wav"
      ? "audio/wav"
      : ext === "m4a"
        ? "audio/mp4"
        : ext === "ogg"
          ? "audio/ogg"
          : "audio/mpeg";

  const safeTitle = String(project.title || "beat")
    .replace(/[^\w\-]+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 48)
    .replace(/^-|-$/g, "") || "beat";
  const filename = `${safeTitle}.${ext === "mpeg" ? "mp3" : ext}`;

  const isPreview = url.searchParams.get("preview") === "1" || url.searchParams.get("stream") === "1";
  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": isPreview
        ? `inline; filename="${filename}"`
        : `attachment; filename="${filename}"`,
      "Content-Length": String(buf.length),
      "Cache-Control": "private, no-store",
      "Accept-Ranges": "bytes",
    },
  });
}
