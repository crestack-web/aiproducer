import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { resolveProjectAccess } from "@/lib/sessions/project-access";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ id: string }> };

const ALLOWED_STATUS = new Set([
  "draft",
  "generating_beat",
  "beat_ready",
  "analyzing",
  "blueprint_ready",
  "recording",
  "processing",
  "mixing",
  "mastering",
  "complete",
  "failed",
]);

/** GET /api/projects/:id */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const { user, supabase, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const access = await resolveProjectAccess(supabase, user.id, id, "view");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { data, error: dbError } = await access.db
    .from("projects")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (dbError) {
    console.error("get project", dbError);
    return NextResponse.json({ error: "Could not load project" }, { status: 500 });
  }
  if (!data) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({ project: data });
}

/**
 * PATCH /api/projects/:id
 * Update project fields (status, title). Used to mark session as recording so reopen resumes plan/session.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const { user, supabase, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const access = await resolveProjectAccess(supabase, user.id, id, "edit");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const db = access.db;

  let body: {
    status?: string;
    title?: string;
    metadata?: Record<string, unknown>;
    production_direction?: Record<string, unknown>;
  } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { data: fullProj } = await db
    .from("projects")
    .select("id, status, metadata")
    .eq("id", id)
    .maybeSingle();

  const patch: Record<string, unknown> = {};
  if (typeof body.title === "string" && body.title.trim()) {
    patch.title = body.title.trim().slice(0, 120);
  }
  if (typeof body.status === "string") {
    if (!ALLOWED_STATUS.has(body.status)) {
      return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    }
    patch.status = body.status;
  }

  // Client-editable metadata is allowlisted. Entitlement/payment keys
  // (download_unlocked, session_paid, whop_pending, …) live in the same JSON
  // and are written only by server payment flows — merging arbitrary client
  // metadata here let any editor unlock downloads for free.
  const clientMeta: Record<string, unknown> = {};
  if (body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata)) {
    if (typeof body.metadata.cover_url === "string") {
      clientMeta.cover_url = body.metadata.cover_url;
    }
    if (
      body.metadata.beat_studio &&
      typeof body.metadata.beat_studio === "object" &&
      !Array.isArray(body.metadata.beat_studio)
    ) {
      clientMeta.beat_studio = body.metadata.beat_studio;
    }
    if (typeof body.metadata.showcase_opt_in === "boolean") {
      clientMeta.showcase_opt_in = body.metadata.showcase_opt_in;
    }
  }

  const hasProductionDirection =
    body.production_direction &&
    typeof body.production_direction === "object" &&
    !Array.isArray(body.production_direction);
  if (hasProductionDirection || Object.keys(clientMeta).length > 0) {
    const prev =
      fullProj?.metadata && typeof fullProj.metadata === "object"
        ? (fullProj.metadata as Record<string, unknown>)
        : {};
    patch.metadata = {
      ...prev,
      ...clientMeta,
      ...(hasProductionDirection
        ? { production_direction: body.production_direction }
        : {}),
    };
  }

  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }

  // Collaborators can't change the project's lifecycle status (owner flow only).
  if (!access.isOwner) delete patch.status;
  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }

  const { data: updated, error: upErr } = await db
    .from("projects")
    .update(patch)
    .eq("id", id)
    .select("*")
    .single();

  if (upErr || !updated) {
    console.error("patch project", upErr);
    return NextResponse.json({ error: "Could not update project" }, { status: 500 });
  }

  return NextResponse.json({ project: updated });
}

/** DELETE /api/projects/:id — remove a project (and related rows) */
export async function DELETE(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const { user, supabase, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: project } = await supabase
    .from("projects")
    .select("id, status")
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Ownership verified above; cleanup runs as service role because job/quota
  // tables are no longer client-deletable (deleting them reset quotas).
  const service = createServiceClient();
  for (const table of [
    "recordings",
    "recording_tasks",
    "production_tasks",
    "samples",
    "beats",
    "jobs",
    "song_versions",
    "music_generation_jobs",
  ] as const) {
    const { error: relErr } = await service.from(table).delete().eq("project_id", id);
    if (relErr) console.warn(`cleanup ${table}`, relErr.message);
  }

  const { error: delErr } = await service
    .from("projects")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id);

  if (delErr) {
    console.error("delete project", delErr);
    return NextResponse.json({ error: "Could not delete project" }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
