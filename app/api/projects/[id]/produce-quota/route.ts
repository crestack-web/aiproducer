import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/service";
import { getProduceQuota } from "@/lib/produce-quota";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/projects/:id/produce-quota
 * Per-song produce usage ("Produce 3 of 5"), extra-produce credit cost and wallet balance.
 * Also reconciles refunds for failed extra produces.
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
    .select("id, user_id, title, metadata")
    .eq("id", projectId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const quota = await getProduceQuota(service, projectId, user.id);
  const meta = (project.metadata || {}) as Record<string, unknown>;
  return NextResponse.json({
    ...quota,
    title: project.title || "Untitled",
    // Unlock is project-level and covers every version (V1..Vn).
    unlocked: meta.download_unlocked === true || meta.session_paid === true,
  });
}
