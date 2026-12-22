import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { resolveProjectAccess } from "@/lib/sessions/project-access";
import { createServiceClient } from "@/lib/supabase/server";
import { isWavBuffer, ensureStereoWavForRoex } from "@/lib/audio/wav";
import { convertBufferToWav } from "@/lib/audio/convert-to-wav";
import { detectAudioFormat } from "@/lib/audio/roex-assets";
import {
  MAX_RECORDING_UPLOAD_BYTES,
  clampDurationMs,
  clampPlacementMs,
  createSignedDownloadUrl,
  createSignedUploadUrl,
  isAudioContentType,
  parseDeclaredUploadSize,
  recordingPath,
  uploadBuffer,
} from "@/lib/storage";
import { assessDurationAlignment } from "@/lib/audio/timing";
import { analyzeMetadataOnly } from "@/lib/audio/analysis";
import type { AudioAnalysis } from "@/lib/audio/analysis-types";
import { vocalStemKind } from "@/lib/audio/produce-job";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Unique storage key per take. take_number comes from a row count, so two concurrent
 * uploads (e.g. both halves of a Console split) can get the same number; sharing the
 * key made the second upload overwrite the first file. A short random tag prevents that.
 */
function uniqueTakePath(base: string): string {
  const tag = randomUUID().slice(0, 8);
  const dot = base.lastIndexOf(".");
  const slash = base.lastIndexOf("/");
  return dot > slash ? `${base.slice(0, dot)}-${tag}${base.slice(dot)}` : `${base}-${tag}`;
}

/** Optional client clip id (Console split placeholder, e.g. "local-L-…"). Bounded, trimmed. */
function readClientClipId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > 120) return null;
  return s;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Optional id field. Any non-empty value is returned so a malformed parent id is rejected (409). */
function readOptionalId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s ? s : null;
}

/** True only when `recordingId` is a recording row of `taskId`. */
async function recordingBelongsToTask(
  service: ReturnType<typeof createServiceClient>,
  recordingId: string,
  taskId: string
): Promise<boolean> {
  if (!UUID_RE.test(recordingId)) return false;
  try {
    const { data, error } = await service
      .from("recordings")
      .select("id")
      .eq("id", recordingId)
      .eq("task_id", taskId)
      .maybeSingle();
    if (error) {
      console.error("[recordings] split parent lookup", error);
      return false;
    }
    return Boolean(data);
  } catch (e) {
    console.error("[recordings] split parent lookup", e);
    return false;
  }
}

async function loadTaskContext(service: ReturnType<typeof createServiceClient>, taskId: string) {
  const { data: task } = await service
    .from("recording_tasks")
    .select("id, project_id, status, type, start_ms, end_ms, section_id, metadata, instruction")
    .eq("id", taskId)
    .maybeSingle();
  if (!task) return null;

  let section: {
    id: string;
    type: string;
    label: string | null;
    start_ms: number;
    end_ms: number;
    start_bar: number | null;
    end_bar: number | null;
  } | null = null;

  if (task.section_id) {
    const { data: sec } = await service
      .from("song_sections")
      .select("id, type, label, start_ms, end_ms, start_bar, end_bar")
      .eq("id", task.section_id)
      .maybeSingle();
    section = sec;
  }

  const meta = (task.metadata && typeof task.metadata === "object" ? task.metadata : {}) as Record<
    string,
    unknown
  >;

  const timeline_start_ms =
    typeof task.start_ms === "number"
      ? task.start_ms
      : typeof section?.start_ms === "number"
        ? section.start_ms
        : 0;
  const timeline_end_ms =
    typeof task.end_ms === "number"
      ? task.end_ms
      : typeof section?.end_ms === "number"
        ? section.end_ms
        : null;

  const expected_ms =
    timeline_end_ms != null && timeline_end_ms > timeline_start_ms
      ? timeline_end_ms - timeline_start_ms
      : null;

  const role = vocalStemKind(task.type || "LEAD");

  return {
    task,
    section,
    meta,
    timeline_start_ms,
    timeline_end_ms,
    expected_ms,
    role,
    section_label: (meta.section_label as string) || section?.label || section?.type || null,
    start_bar: (meta.start_bar as number) || section?.start_bar || null,
    end_bar: (meta.end_bar as number) || section?.end_bar || null,
  };
}

/** Strip columns that are missing from the live schema (migration not applied yet). */
async function insertRecordingWithFallback(
  service: ReturnType<typeof createServiceClient>,
  row: Record<string, unknown>
): Promise<{ recording: Record<string, unknown> | null; error: { message?: string } | null }> {
  const attempts: Record<string, unknown>[] = [
    { ...row, original_path: row.audio_path, processed_path: row.audio_path, is_selected: true },
    { ...row, is_selected: true },
    { ...row },
  ];

  // Progressive strip of section-aware / pipeline columns if schema cache lacks them
  const optionalKeys = [
    "alignment_status",
    "timeline_start_ms",
    "timeline_end_ms",
    "original_audio_path",
    "role",
    "original_path",
    "processed_path",
    "is_selected",
  ];

  let lastError: { message?: string } | null = null;

  for (const attempt of attempts) {
    const { data, error } = await service.from("recordings").insert(attempt).select().single();
    if (!error && data) {
      if (!(attempt as { is_selected?: boolean }).is_selected && data.id) {
        try {
          await service.from("recordings").update({ is_selected: true }).eq("id", data.id as string);
        } catch {
          /* is_selected column may be missing */
        }
      }
      return { recording: data, error: null };
    }
    lastError = error;
    const msg = (error?.message || "").toLowerCase();
    if (!/column|schema cache|could not find/i.test(msg)) {
      continue;
    }
  }

  // Explicit strip loop for any remaining missing columns
  let working: Record<string, unknown> = {
    project_id: row.project_id,
    task_id: row.task_id,
    audio_path: row.audio_path,
    duration_ms: row.duration_ms,
    take_number: row.take_number,
    status: row.status,
    metadata: row.metadata,
  };

  for (const key of optionalKeys) {
    if (key in row) working[key] = row[key];
  }
  working.is_selected = true;

  for (let i = 0; i < optionalKeys.length + 2; i++) {
    const { data, error } = await service.from("recordings").insert(working).select().single();
    if (!error && data) return { recording: data, error: null };
    lastError = error;
    const msg = error?.message || "";
    const match = msg.match(/'([^']+)' column/i) || msg.match(/column "([^"]+)"/i);
    if (match?.[1] && match[1] in working) {
      const copy = { ...working };
      delete copy[match[1]];
      // Also stash missing field into metadata so data is not lost
      const meta =
        copy.metadata && typeof copy.metadata === "object"
          ? { ...(copy.metadata as object) }
          : {};
      (meta as Record<string, unknown>)[`_missing_col_${match[1]}`] = row[match[1]];
      copy.metadata = meta;
      working = copy;
      continue;
    }
    // Strip next optional key
    for (const k of optionalKeys) {
      if (k in working) {
        const copy = { ...working };
        delete copy[k];
        working = copy;
        break;
      }
    }
  }

  // Absolute minimum
  const minimal = {
    project_id: row.project_id,
    task_id: row.task_id,
    audio_path: row.audio_path,
    duration_ms: row.duration_ms ?? null,
    take_number: row.take_number,
    status: row.status || "uploaded",
    metadata: row.metadata || {},
  };
  const { data, error } = await service.from("recordings").insert(minimal).select().single();
  if (!error && data) return { recording: data, error: null };
  return { recording: null, error: error || lastError };
}

export async function GET(_req: Request, ctx: Ctx) {
  const { id: taskId } = await ctx.params;
  const { user, supabase, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: task } = await createServiceClient()
    .from("recording_tasks")
    .select("id, project_id")
    .eq("id", taskId)
    .maybeSingle();

  if (!task) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const access = await resolveProjectAccess(supabase, user.id, task.project_id, "view");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  const service = createServiceClient();
  const { data: recordings, error: rErr } = await service
    .from("recordings")
    .select("*")
    .eq("task_id", taskId)
    .order("take_number", { ascending: true });

  if (rErr) return NextResponse.json({ error: "Could not list recordings" }, { status: 500 });

  const withUrls = await Promise.all(
    (recordings ?? []).map(async (r) => {
      let audio_url: string | null = null;
      try {
        audio_url = await createSignedDownloadUrl(r.audio_path, 3600);
      } catch {
        /* ignore */
      }
      const meta = (r.metadata || {}) as Record<string, unknown>;
      const recording_offset_ms =
        typeof r.recording_offset_ms === "number"
          ? r.recording_offset_ms
          : typeof meta.recording_offset_ms === "number"
            ? (meta.recording_offset_ms as number)
            : 0;
      const placement_start_ms =
        typeof meta.placement_start_ms === "number"
          ? (meta.placement_start_ms as number)
          : null;
      return {
        ...r,
        audio_url,
        recording_offset_ms,
        placement_start_ms,
      };
    })
  );

  return NextResponse.json({ recordings: withUrls });
}

export async function POST(req: Request, ctx: Ctx) {
  const { id: taskId } = await ctx.params;
  const { user, supabase, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const service = createServiceClient();
  const ctxData = await loadTaskContext(service, taskId);
  if (!ctxData) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { task } = ctxData;

  const access = await resolveProjectAccess(supabase, user.id, task.project_id, "record");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  const { count } = await service
    .from("recordings")
    .select("*", { count: "exact", head: true })
    .eq("task_id", taskId);

  const takeNumber = (count ?? 0) + 1;
  const contentTypeHeader = req.headers.get("content-type") || "";

  if (contentTypeHeader.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    if (!file || !(file instanceof Blob)) {
      return NextResponse.json({ error: "Missing file field" }, { status: 400 });
    }

    const source = String(form.get("source") || "record");
    const clientClipId = readClientClipId(form.get("client_clip_id"));
    const splitParentId = readOptionalId(form.get("split_parent_recording_id"));
    if (splitParentId) {
      const owns = await recordingBelongsToTask(service, splitParentId, taskId);
      if (!owns) {
        console.warn("[recordings] split parent not owned by task", { taskId, splitParentId });
        return NextResponse.json(
          {
            error: "This split belongs to a different track. Refresh the Console and split again.",
            code: "split_parent_mismatch",
          },
          { status: 409 }
        );
      }
    }
    // Cap before buffering the whole body in memory. Legit clients send
    // multipart only for small takes (<= ~3.2MB) and signed PUT above that.
    if (file.size > 25 * 1024 * 1024) {
      return NextResponse.json(
        { error: "Recording file too large for direct upload. Use signed upload." },
        { status: 413 }
      );
    }
    const buf = Buffer.from(await file.arrayBuffer());
    if (!buf.length) {
      return NextResponse.json({ error: "Empty audio file" }, { status: 400 });
    }

    // Prefer magic-byte format over browser MIME (iOS often sends empty/wrong type).
    const detected = detectAudioFormat(buf, (file as File).name || file.type || "");
    const ext =
      detected.format === "wav"
        ? "wav"
        : detected.format === "mp3"
          ? "mp3"
          : detected.format === "m4a"
            ? "m4a"
            : detected.format === "webm"
              ? "webm"
              : (file.type || "").includes("wav")
                ? "wav"
                : "webm";
    const contentType =
      detected.format !== "unknown"
        ? detected.contentType
        : file.type || "application/octet-stream";

    // Produce requires WAV stems — convert server-side when client sent phone format
    // Buffer.from normalizes Node Buffer generic ArrayBuffer vs ArrayBufferLike for TS 5.x
    let uploadBuf: Buffer = Buffer.from(buf);
    let uploadExt = ext;
    let uploadContentType = contentType;
    if (source === "record" && !isWavBuffer(buf)) {
      console.warn("[recordings] non-WAV upload for record source — converting", {
        taskId,
        format: detected.format,
        bytes: buf.length,
        clientType: file.type,
      });
      try {
        const conv = await convertBufferToWav(Buffer.from(buf), (file as File).name || ext);
        uploadBuf = Buffer.from(ensureStereoWavForRoex(Buffer.from(conv.buffer)));
        uploadExt = "wav";
        uploadContentType = "audio/wav";
        console.info("[recordings] converted to WAV", {
          taskId,
          method: conv.method,
          outBytes: uploadBuf.length,
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error("[recordings] WAV convert failed", taskId, msg);
        // Still store original so take is not lost; produce will try again / fail clearly
      }
    }

    const path = uniqueTakePath(recordingPath(user.id, task.project_id, taskId, takeNumber, uploadExt));

    try {
      await uploadBuffer(path, uploadBuf, uploadContentType);
    } catch (upErr) {
      console.error("upload", upErr);
      return NextResponse.json(
        { error: `Upload failed: ${upErr instanceof Error ? upErr.message : "storage error"}` },
        { status: 500 }
      );
    }

    const durationMs = clampDurationMs(form.get("duration_ms"));
    const recordingOffsetMs = clampPlacementMs(form.get("recording_offset_ms"));
    const clientPlacement = Number(form.get("placement_start_ms") || NaN);
    const placementStartMs = Number.isFinite(clientPlacement)
      ? clampPlacementMs(clientPlacement)
      : clampPlacementMs(ctxData.timeline_start_ms + recordingOffsetMs);
    // timeline_start_ms column remains canonical SECTION start (task.start_ms).
    // placement_start_ms / recording_offset_ms live in metadata for produce/review.
    const alignment = assessDurationAlignment(durationMs, ctxData.expected_ms);

    let clientAnalysis: AudioAnalysis | null = null;
    const analysisRaw = form.get("analysis");
    if (typeof analysisRaw === "string" && analysisRaw.trim()) {
      try {
        clientAnalysis = JSON.parse(analysisRaw) as AudioAnalysis;
      } catch {
        clientAnalysis = null;
      }
    }
    const analysis: AudioAnalysis =
      clientAnalysis ||
      analyzeMetadataOnly({
        durationMs,
        expectedDurationMs: ctxData.expected_ms,
        timelineStartMs: ctxData.timeline_start_ms,
        timelineEndMs: ctxData.timeline_end_ms,
        projectId: task.project_id,
        sectionId: (ctxData.section?.id || task.section_id || null) as string | null,
        role: ctxData.role,
      });

    const sessionTimelineRaw = form.get("session_timeline");
    let sessionTimelineMeta: unknown = null;
    if (typeof sessionTimelineRaw === "string" && sessionTimelineRaw.trim()) {
      try {
        sessionTimelineMeta = JSON.parse(sessionTimelineRaw);
      } catch {
        sessionTimelineMeta = null;
      }
    }

    const sectionMeta = {
      source,
      task_id: taskId,
      section_id: ctxData.section?.id || task.section_id || null,
      section_type: ctxData.section?.type || ctxData.meta.section_type || null,
      section_label: ctxData.section_label,
      start_bar: ctxData.start_bar,
      end_bar: ctxData.end_bar,
      // Canonical musical section (never rewritten by plan selection)
      timeline_start_ms: ctxData.timeline_start_ms,
      timeline_end_ms: ctxData.timeline_end_ms,
      section_start_ms: ctxData.timeline_start_ms,
      section_end_ms: ctxData.timeline_end_ms,
      recording_offset_ms: recordingOffsetMs,
      placement_start_ms: placementStartMs,
      expected_duration_ms: ctxData.expected_ms,
      actual_duration_ms: durationMs,
      recorded_duration_ms: durationMs,
      alignment,
      alignment_status: alignment.status,
      role: ctxData.role,
      analysis,
      analyzer_version: analysis.analyzerVersion,
      session_timeline: sessionTimelineMeta,
      // Console split halves: the client's placeholder clip id, so a layout saved before the
      // upload returned can be mapped onto this recording (see PATCH /api/recording-tasks/:id).
      ...(clientClipId ? { client_clip_id: clientClipId } : {}),
      ...(splitParentId ? { split_parent_recording_id: splitParentId } : {}),
    };

    // Console split uploads send keep_unselected=1: the other split region(s) on this
    // track must stay selected, so skip the exclusive deselect.
    const keepUnselectedRaw = form.get("keep_unselected");
    const keepOthersSelected =
      typeof keepUnselectedRaw === "string" &&
      ["1", "true", "yes"].includes(keepUnselectedRaw.trim().toLowerCase());
    if (!keepOthersSelected) {
      try {
        await service.from("recordings").update({ is_selected: false }).eq("task_id", taskId);
      } catch {
        /* is_selected column may be missing */
      }
    }
    // A new take on a track whose recording was deleted makes it a normal track again
    await unmarkTakesCleared(service, taskId);

    const baseRow: Record<string, unknown> = {
      project_id: task.project_id,
      task_id: taskId,
      audio_path: path,
      duration_ms: durationMs,
      take_number: takeNumber,
      status: "uploaded",
      timeline_start_ms: ctxData.timeline_start_ms,
      timeline_end_ms: ctxData.timeline_end_ms,
      original_audio_path: path,
      alignment_status: alignment.status,
      role: ctxData.role,
      metadata: sectionMeta,
    };

    const { recording, error: insErr } = await insertRecordingWithFallback(service, baseRow);

    if (!recording) {
      console.error("insert recording", insErr);
      return NextResponse.json(
        {
          error: `Could not save recording: ${insErr?.message || "unknown"}. Apply migration 20260816100000_section_aware_recordings if alignment_status is missing.`,
        },
        { status: 500 }
      );
    }

    {
      const full = await service
        .from("recording_tasks")
        .update({ status: "completed", active: true, selected_in_plan: true })
        .eq("id", taskId);
      if (full.error) {
        await service.from("recording_tasks").update({ status: "completed" }).eq("id", taskId);
      }
    }

    let audio_url: string | null = null;
    try {
      audio_url = await createSignedDownloadUrl(path, 3600);
    } catch {
      /* ignore */
    }

    return NextResponse.json(
      {
        recording: { ...recording, audio_url },
        saved: true,
        project_id: task.project_id,
        task_id: taskId,
        placement: sectionMeta,
        alignment,
        analysis,
      },
      { status: 201 }
    );
  }

  let duration_ms: number | undefined;
  let content_type = "audio/webm";
  let declaredSize: number | null = null;
  let clientPlacementMs: number | undefined;
  let clientOffsetMs = 0;
  let jsonClientClipId: string | null = null;
  let jsonSplitParentId: string | null = null;
  try {
    const json = await req.json();
    jsonClientClipId = readClientClipId(json?.client_clip_id);
    jsonSplitParentId = readOptionalId(json?.split_parent_recording_id);
    duration_ms = clampDurationMs(json.duration_ms) ?? undefined;
    if (typeof json.content_type === "string" && isAudioContentType(json.content_type)) {
      content_type = json.content_type;
    }
    declaredSize = parseDeclaredUploadSize(json.size ?? json.content_length);
    if (typeof json.placement_start_ms === "number" && Number.isFinite(json.placement_start_ms)) {
      clientPlacementMs = clampPlacementMs(json.placement_start_ms);
    }
    if (typeof json.recording_offset_ms === "number" && Number.isFinite(json.recording_offset_ms)) {
      clientOffsetMs = clampPlacementMs(json.recording_offset_ms);
    }
  } catch {
    /* empty body ok */
  }

  if (jsonSplitParentId && !(await recordingBelongsToTask(service, jsonSplitParentId, taskId))) {
    console.warn("[recordings] split parent not owned by task", { taskId, splitParentId: jsonSplitParentId });
    return NextResponse.json(
      {
        error: "This split belongs to a different track. Refresh the Console and split again.",
        code: "split_parent_mismatch",
      },
      { status: 409 }
    );
  }

  const alignment = assessDurationAlignment(duration_ms ?? null, ctxData.expected_ms);
  const analysis = analyzeMetadataOnly({
    durationMs: duration_ms ?? null,
    expectedDurationMs: ctxData.expected_ms,
    timelineStartMs: ctxData.timeline_start_ms,
    timelineEndMs: ctxData.timeline_end_ms,
    projectId: task.project_id,
    sectionId: (ctxData.section?.id || task.section_id || null) as string | null,
    role: ctxData.role,
  });
  if (declaredSize != null && declaredSize > MAX_RECORDING_UPLOAD_BYTES) {
    return NextResponse.json(
      {
        error: `Recording file is too large (max ${Math.round(MAX_RECORDING_UPLOAD_BYTES / (1024 * 1024))}MB).`,
      },
      { status: 413 }
    );
  }
  const ext = content_type.includes("wav") ? "wav" : content_type.includes("mp3") ? "mp3" : "webm";
  const path = uniqueTakePath(recordingPath(user.id, task.project_id, taskId, takeNumber, ext));

  let signed;
  try {
    // Bind the exact declared size into the signature when the client sends
    // it (fetch PUT of a Blob sends that exact Content-Length). Clients that
    // don't declare yet still work; see report note on adding size client-side.
    signed = await createSignedUploadUrl(path, {
      contentType: content_type,
      ...(declaredSize ? { contentLength: declaredSize } : {}),
    });
  } catch (e) {
    console.error("signed upload", e);
    return NextResponse.json({ error: "Could not create upload URL" }, { status: 500 });
  }

  const signedRow: Record<string, unknown> = {
    project_id: task.project_id,
    task_id: taskId,
    audio_path: path,
    duration_ms: duration_ms ?? null,
    take_number: takeNumber,
    status: "uploaded",
    is_selected: true,
    timeline_start_ms: ctxData.timeline_start_ms,
    timeline_end_ms: ctxData.timeline_end_ms,
    original_audio_path: path,
    alignment_status: alignment.status,
    role: ctxData.role,
    metadata: {
      pending_client_upload: true,
      section_id: ctxData.section?.id || task.section_id || null,
      section_label: ctxData.section_label,
      start_bar: ctxData.start_bar,
      end_bar: ctxData.end_bar,
      timeline_start_ms: ctxData.timeline_start_ms,
      timeline_end_ms: ctxData.timeline_end_ms,
      placement_start_ms:
        clientPlacementMs != null
          ? clientPlacementMs
          : clampPlacementMs(ctxData.timeline_start_ms + clientOffsetMs),
      ...(declaredSize ? { declared_upload_bytes: declaredSize } : {}),
      recording_offset_ms: clientOffsetMs,
      role: ctxData.role,
      alignment,
      alignment_status: alignment.status,
      analysis,
      analyzer_version: analysis.analyzerVersion,
      ...(jsonClientClipId ? { client_clip_id: jsonClientClipId } : {}),
      ...(jsonSplitParentId ? { split_parent_recording_id: jsonSplitParentId } : {}),
    },
  };

  const { recording, error: insErr } = await insertRecordingWithFallback(service, signedRow);

  if (!recording) {
    console.error("insert recording", insErr);
    return NextResponse.json(
      {
        error: `Could not save recording row: ${insErr?.message || "unknown"}`,
      },
      { status: 500 }
    );
  }

  // Same as direct upload: artist has a take on this track — plan is ready for Produce
  {
      const full = await service
        .from("recording_tasks")
        .update({ status: "completed", active: true, selected_in_plan: true })
        .eq("id", taskId);
      if (full.error) {
        await service.from("recording_tasks").update({ status: "completed" }).eq("id", taskId);
      }
    }
  try {
    await service.from("recordings").update({ is_selected: true }).eq("id", recording.id as string);
  } catch {
    /* optional column */
  }

  return NextResponse.json(
    {
      recording,
      upload: {
        signedUrl: signed.signedUrl,
        path: signed.path,
        method: "PUT",
        headers: { "Content-Type": content_type },
      },
      placement: {
        timeline_start_ms: ctxData.timeline_start_ms,
        timeline_end_ms: ctxData.timeline_end_ms,
        role: ctxData.role,
      },
      alignment,
      analysis,
    },
    { status: 201 }
  );
}

async function unmarkTakesCleared(db: { from: (t: string) => any }, taskId: string) {
  try {
    const { data } = await db.from("recording_tasks").select("metadata").eq("id", taskId).maybeSingle();
    const meta = data?.metadata && typeof data.metadata === "object" ? { ...data.metadata } : null;
    if (meta && meta.takes_cleared) {
      delete meta.takes_cleared;
      await db.from("recording_tasks").update({ metadata: meta }).eq("id", taskId);
    }
  } catch {
    /* best effort */
  }
}
