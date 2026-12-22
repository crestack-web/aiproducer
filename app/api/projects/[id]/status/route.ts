import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { resolveProjectAccess } from "@/lib/sessions/project-access";
import { getPipelineMode } from "@/lib/audio/pipeline";
import { createServiceClient } from "@/lib/supabase/server";
import { createSignedDownloadUrl, isStoragePath } from "@/lib/storage";
import { getRoexEnv } from "@/lib/env";

type Ctx = { params: Promise<{ id: string }> };

export const maxDuration = 60;

/** GET /api/projects/:id/status — project + latest job; advances produce jobs while polling. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const { user, supabase, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const access = await resolveProjectAccess(supabase, user.id, id, "view");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { data: project, error: pErr } = await access.db
    .from("projects")
    .select("id, status, title, genre, mood, tempo, prompt, updated_at")
    .eq("id", id)
    .maybeSingle();

  if (pErr || !project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const service = createServiceClient();
// Status is read-only. Worker owns tickProduceJob (Phase 2).

  const { data: jobs } = await service
    .from("jobs")
    .select(
      "id, type, status, progress, stage, error, provider_task_id, output_data, created_at, started_at, completed_at, attempts"
    )
    .eq("project_id", id)
    .order("created_at", { ascending: false })
    .limit(5);

  // Prefer audio_versions; fall back to songs (AP engine writes here)
  let { data: master } = await service
    .from("audio_versions")
    .select("*")
    .eq("project_id", id)
    .eq("kind", "master")
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!master?.audio_path) {
    const { data: song } = await service
      .from("songs")
      .select("id, audio_path, status, version, metadata, created_at")
      .eq("project_id", id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (song?.audio_path) {
      master = {
        id: song.id,
        project_id: id,
        kind: "master",
        version: song.version ?? 1,
        audio_path: song.audio_path,
        metadata: song.metadata,
        created_at: song.created_at,
      } as typeof master;
    }
  }

  // Also resolve from latest complete job output if still missing
  if (!master?.audio_path && jobs?.length) {
    const done = jobs.find(
      (j) =>
        j.type === "PRODUCE_SONG" &&
        (j.status === "complete" || j.status === "completed") &&
        j.output_data &&
        typeof j.output_data === "object"
    );
    const od = (done?.output_data || {}) as { master_storage_path?: string };
    if (od.master_storage_path && isStoragePath(od.master_storage_path)) {
      master = {
        id: done!.id,
        project_id: id,
        kind: "master",
        version: 1,
        audio_path: od.master_storage_path,
        metadata: od,
        created_at: done!.completed_at || done!.created_at,
      } as typeof master;
    }
  }

  let master_url: string | null = null;
  if (master?.audio_path && isStoragePath(master.audio_path)) {
    try {
      master_url = await createSignedDownloadUrl(master.audio_path, 900);
    } catch {
      master_url = null;
    }
  }

  const { data: projNow } = await service.from("projects").select("status").eq("id", id).maybeSingle();

  const { count: recordingCount } = await service
    .from("recordings")
    .select("id", { count: "exact", head: true })
    .eq("project_id", id);

  const { data: planTasks } = await service
    .from("recording_tasks")
    .select("id, active, selected_in_plan, status")
    .eq("project_id", id);

  const sessionTaskCount = (planTasks || []).filter((row) => {
    if (row.active === false) return false;
    if (row.selected_in_plan === false) return false;
    if (row.status === "skipped") return false;
    return true;
  }).length;

  // If a real master exists, the project is produced — even if status lagged on "recording"
  let statusOut = String(projNow?.status || project.status || "");
  const hasMaster =
    Boolean(master_url) ||
    (master?.audio_path &&
      typeof master.audio_path === "string" &&
      !String(master.audio_path).startsWith("mock://"));
  if (hasMaster) {
    const s = statusOut.toLowerCase();
    if (s !== "complete" && s !== "completed" && s !== "produced" && s !== "done") {
      statusOut = "complete";
      // Persist so next load opens the done screen
      await service.from("projects").update({ status: "complete" }).eq("id", id);
    }
  }

  // Clients only need readiness signals, not storage keys: replace path/url
  // values in job output and the master row with a truthy placeholder so
  // collaborators/viewers don't receive downloadable locations.
  const sanitize = (value: unknown): unknown => {
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(sanitize);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/(^|_)(path|url|key)$/i.test(k) && typeof v === "string" && v) {
        out[k] = "ready";
      } else {
        out[k] = sanitize(v);
      }
    }
    return out;
  };

  return NextResponse.json({
    project: { ...project, status: statusOut },
    jobs: (jobs ?? []).map((j) => ({
      ...j,
      provider_task_id: undefined,
      output_data: sanitize(j.output_data),
    })),
    master: master ? sanitize(master) : master,
    master_url,
    recording_count: recordingCount ?? 0,
    session_task_count: sessionTaskCount,
    mode: getPipelineMode(),
    roex_env: getRoexEnv(),
  });
}
