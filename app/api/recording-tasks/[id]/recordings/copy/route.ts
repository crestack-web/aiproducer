import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { resolveProjectAccess } from "@/lib/sessions/project-access";
import { createServiceClient } from "@/lib/supabase/server";
import {
  createSignedDownloadUrl,
  downloadStorageObject,
  isStoragePath,
  recordingPath,
  uploadBuffer,
} from "@/lib/storage";

type Ctx = { params: Promise<{ id: string }> };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Same pattern as the recordings route: never reuse a storage key across takes. */
function uniqueTakePath(base: string): string {
  const tag = randomUUID().slice(0, 8);
  const dot = base.lastIndexOf(".");
  const slash = base.lastIndexOf("/");
  return dot > slash ? `${base.slice(0, dot)}-${tag}${base.slice(dot)}` : `${base}-${tag}`;
}

function readClientClipId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > 120) return null;
  return s;
}

function extFromPath(path: string): string {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  if (dot > slash && dot < path.length - 1) {
    const e = path.slice(dot + 1).toLowerCase();
    if (/^[a-z0-9]{2,5}$/.test(e)) return e;
  }
  return "wav";
}

function contentTypeForExt(ext: string): string {
  switch (ext) {
    case "wav":
      return "audio/wav";
    case "mp3":
      return "audio/mpeg";
    case "m4a":
      return "audio/mp4";
    case "webm":
      return "audio/webm";
    case "ogg":
      return "audio/ogg";
    default:
      return "application/octet-stream";
  }
}

/**
 * POST /api/recording-tasks/:id/recordings/copy
 * Body: { source_recording_id: uuid, client_clip_id?: string }
 *
 * Console clip paste. Creates an INDEPENDENT take on the target task (:id): the source
 * audio object is copied to a new unique key under the target task and a new recordings
 * row is inserted for the target task. The pasted clip never references another track's
 * recording (that is what caused the duplicate/split corruption fixed in PRs #61/#62).
 */
export async function POST(req: Request, ctx: Ctx) {
  const { id: taskId } = await ctx.params;
  const { user, supabase, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: Record<string, unknown> = {};
  try {
    const j = await req.json();
    if (j && typeof j === "object") body = j as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const sourceRecordingId =
    typeof body.source_recording_id === "string" ? body.source_recording_id.trim() : "";
  if (!UUID_RE.test(sourceRecordingId)) {
    return NextResponse.json({ error: "source_recording_id is required" }, { status: 400 });
  }
  const clientClipId = readClientClipId(body.client_clip_id);

  const service = createServiceClient();

  const { data: task } = await service
    .from("recording_tasks")
    .select("id, project_id, metadata")
    .eq("id", taskId)
    .maybeSingle();
  if (!task) return NextResponse.json({ error: "Track not found" }, { status: 404 });

  const access = await resolveProjectAccess(supabase, user.id, task.project_id, "record");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  const { data: src } = await service
    .from("recordings")
    .select("*")
    .eq("id", sourceRecordingId)
    .maybeSingle();
  if (!src) return NextResponse.json({ error: "Copied clip not found" }, { status: 404 });

  // Source take's track must exist and live in the same project as the target track.
  const { data: srcTask } = await service
    .from("recording_tasks")
    .select("id, project_id")
    .eq("id", src.task_id as string)
    .maybeSingle();
  const srcProjectId = (srcTask?.project_id as string | undefined) ?? (src.project_id as string | undefined);
  if (!srcTask || !srcProjectId || srcProjectId !== task.project_id || (src.project_id && src.project_id !== task.project_id)) {
    return NextResponse.json(
      { error: "Clips can only be pasted within the same song.", code: "cross_project_paste" },
      { status: 409 }
    );
  }
  // Also verify the caller can access the source project (same project, but be explicit).
  const srcAccess = await resolveProjectAccess(supabase, user.id, srcProjectId, "view");
  if (!srcAccess.ok) {
    return NextResponse.json({ error: srcAccess.error }, { status: srcAccess.status });
  }

  const srcPath = typeof src.audio_path === "string" ? src.audio_path : "";
  if (!srcPath || !isStoragePath(srcPath)) {
    return NextResponse.json({ error: "Copied clip has no stored audio" }, { status: 422 });
  }

  const { count } = await service
    .from("recordings")
    .select("*", { count: "exact", head: true })
    .eq("task_id", taskId);
  const takeNumber = (count ?? 0) + 1;

  const ext = extFromPath(srcPath);
  const newPath = uniqueTakePath(recordingPath(user.id, task.project_id, taskId, takeNumber, ext));
  const contentType =
    typeof src.content_type === "string" && src.content_type ? (src.content_type as string) : contentTypeForExt(ext);

  try {
    const buf = await downloadStorageObject(srcPath);
    if (!buf.length) throw new Error("source audio is empty");
    await uploadBuffer(newPath, buf, contentType);
  } catch (e) {
    console.error("[recordings/copy] storage copy failed", { taskId, sourceRecordingId }, e);
    return NextResponse.json(
      { error: `Could not copy clip audio: ${e instanceof Error ? e.message : "storage error"}` },
      { status: 500 }
    );
  }

  const srcMeta: Record<string, unknown> =
    src.metadata && typeof src.metadata === "object" && !Array.isArray(src.metadata)
      ? { ...(src.metadata as Record<string, unknown>) }
      : {};
  // Drop references that belong to the source track / its split lineage.
  delete srcMeta.split_parent_recording_id;
  delete srcMeta.client_clip_id;
  delete srcMeta.pending_client_upload;
  delete srcMeta.duplicated_from_recording_id;
  const newMeta: Record<string, unknown> = {
    ...srcMeta,
    task_id: taskId,
    source: "paste",
    pasted_from_recording_id: sourceRecordingId,
    pasted_from_task_id: src.task_id,
    pasted_at: new Date().toISOString(),
    ...(clientClipId ? { client_clip_id: clientClipId } : {}),
  };

  const COPY_COLS = [
    "user_id",
    "duration_ms",
    "content_type",
    "timeline_start_ms",
    "timeline_end_ms",
    "recording_offset_ms",
    "alignment_status",
    "role",
  ] as const;
  const full: Record<string, unknown> = {
    project_id: task.project_id,
    task_id: taskId,
    audio_path: newPath,
    original_audio_path: newPath,
    status: (src.status as string) || "uploaded",
    take_number: takeNumber,
    is_selected: true,
    metadata: newMeta,
  };
  for (const k of COPY_COLS) {
    if (src[k] != null) full[k] = src[k];
  }

  let recording: Record<string, unknown> | null = null;
  {
    const res = await service.from("recordings").insert(full).select("*").single();
    if (!res.error && res.data) recording = res.data as Record<string, unknown>;
    else console.warn("[recordings/copy] full insert failed", res.error?.message);
  }
  if (!recording) {
    // Schema-resilient fallback (legacy column set)
    const slim: Record<string, unknown> = {
      project_id: task.project_id,
      task_id: taskId,
      audio_path: newPath,
      status: (src.status as string) || "uploaded",
      take_number: takeNumber,
      metadata: newMeta,
    };
    if (src.duration_ms != null) slim.duration_ms = src.duration_ms;
    const res2 = await service.from("recordings").insert(slim).select("*").single();
    if (!res2.error && res2.data) {
      recording = res2.data as Record<string, unknown>;
      try {
        await service.from("recordings").update({ is_selected: true }).eq("id", recording.id as string);
      } catch {
        /* optional column */
      }
    } else {
      console.error("[recordings/copy] insert failed", res2.error);
      return NextResponse.json(
        { error: `Could not save pasted clip: ${res2.error?.message || "unknown"}` },
        { status: 500 }
      );
    }
  }

  // Track now has a take: same post-take bookkeeping as an upload.
  {
    const upd = await service
      .from("recording_tasks")
      .update({ status: "completed", active: true, selected_in_plan: true })
      .eq("id", taskId);
    if (upd.error) {
      await service.from("recording_tasks").update({ status: "completed" }).eq("id", taskId);
    }
  }
  try {
    const tMeta =
      task.metadata && typeof task.metadata === "object" && !Array.isArray(task.metadata)
        ? { ...(task.metadata as Record<string, unknown>) }
        : null;
    if (tMeta && tMeta.takes_cleared) {
      delete tMeta.takes_cleared;
      await service.from("recording_tasks").update({ metadata: tMeta }).eq("id", taskId);
    }
  } catch {
    /* best effort */
  }

  let audio_url: string | null = null;
  try {
    audio_url = await createSignedDownloadUrl(newPath, 3600);
  } catch {
    /* ignore */
  }

  const meta = (recording.metadata || {}) as Record<string, unknown>;
  const recording_offset_ms =
    typeof recording.recording_offset_ms === "number"
      ? (recording.recording_offset_ms as number)
      : typeof meta.recording_offset_ms === "number"
        ? (meta.recording_offset_ms as number)
        : 0;
  const placement_start_ms =
    typeof meta.placement_start_ms === "number" ? (meta.placement_start_ms as number) : null;

  return NextResponse.json(
    {
      recording: { ...recording, audio_url, recording_offset_ms, placement_start_ms },
      pasted: true,
      task_id: taskId,
      project_id: task.project_id,
      source_recording_id: sourceRecordingId,
    },
    { status: 201 }
  );
}
