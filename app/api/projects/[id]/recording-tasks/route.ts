import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { resolveProjectAccess } from "@/lib/sessions/project-access";
import { isConsoleOwned, normalizeEditMode } from "@/lib/edit-ownership";
import { clipRecordingIds } from "@/lib/console/clip-ownership";
import { remapDuplicateClips, stripDuplicateMetadata } from "@/lib/console/duplicate-clips";
import { randomUUID } from "crypto";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/projects/:id/recording-tasks — ordered list for Producer Session */
export async function GET(_req: Request, ctx: Ctx) {
  const { id: projectId } = await ctx.params;
  const { user, supabase: userClient, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const access = await resolveProjectAccess(userClient, user.id, projectId, "view");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const supabase = access.db;

  const url = new URL(_req.url);
  const includeInactive = url.searchParams.get("all") === "1";

  let q = supabase
    .from("recording_tasks")
    .select("*, song_sections(id, type, label, order_index, start_ms, end_ms, start_bar, end_bar)")
    .eq("project_id", projectId)
    .order("start_ms", { ascending: true });

  // Session/recording UI: only active + selected plan tasks
  if (!includeInactive) {
    q = q.or("active.is.null,active.eq.true");
  }

  const { data: tasks, error: tErr } = await q;

  if (tErr) {
    console.error(tErr);
    return NextResponse.json({ error: "Could not load tasks" }, { status: 500 });
  }

  let list = tasks ?? [];
  if (!includeInactive) {
    list = list.filter((t: { selected_in_plan?: boolean | null }) => t.selected_in_plan !== false);
  }

  const ordered = [...list].sort((a: Record<string, unknown>, b: Record<string, unknown>) => {
    const ts = (Number(a.start_ms) || 0) - (Number(b.start_ms) || 0);
    if (ts !== 0) return ts;
    // AI-recommended first (legacy required or recommendation field)
    const ar = a.recommendation === "recommended" || a.required ? 0 : 1;
    const br = b.recommendation === "recommended" || b.required ? 0 : 1;
    if (ar !== br) return ar - br;
    return (Number(b.priority) || 0) - (Number(a.priority) || 0);
  });

  return NextResponse.json({ tasks: ordered });
}

const CreateTrackSchema = z.object({
  type: z
    .enum([
      "lead",
      "double",
      "harmony",
      "harmony_high",
      "harmony_mid",
      "harmony_low",
      "adlib",
      "background",
      "audio",
      "instrumental",
      "custom",
    ])
    .default("custom"),
  title: z.string().min(1).max(80).optional(),
  start_ms: z.number().min(0).default(0),
  end_ms: z.number().min(0).optional(),
  instruction: z.string().max(500).optional(),
  /** Clone an existing task (+ take when present) */
  duplicate_from: z.string().uuid().optional(),
  plan_source: z.enum(["scratch", "console", "artist", "ai"]).optional(),
});

/**
 * POST /api/projects/:id/recording-tasks
 * Phase 3 — artist-created track (upload / extra layer).
 * Same recording_tasks table as AI plan / booth.
 */
export async function POST(req: Request, ctx: Ctx) {
  const { id: projectId } = await ctx.params;
  const { user, supabase: userClient, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const access = await resolveProjectAccess(userClient, user.id, projectId, "record");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const supabase = access.db;
  const { data: project } = await supabase
    .from("projects")
    .select("*")
    .eq("id", projectId)
    .maybeSingle();
  if (!project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const projectMeta = (project.metadata || {}) as Record<string, unknown>;
  const projectEditMode = normalizeEditMode((project as { edit_mode?: string | null }).edit_mode);
  const projectPlanMode = String(projectMeta.plan_mode || "");

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = CreateTrackSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  if (parsed.data.duplicate_from) {
    const { data: src, error: srcErr } = await supabase
      .from("recording_tasks")
      .select("*")
      .eq("id", parsed.data.duplicate_from)
      .eq("project_id", projectId)
      .maybeSingle();
    if (srcErr || !src) {
      return NextResponse.json({ error: "Source track not found" }, { status: 404 });
    }

    const srcMeta =
      src.metadata && typeof src.metadata === "object" && !Array.isArray(src.metadata)
        ? (src.metadata as Record<string, unknown>)
        : {};

    const dupTitle = `${(src.title as string) || (src.type as string) || "Track"} (copy)`;
    const row: Record<string, unknown> = {
      project_id: projectId,
      type: src.type || "custom",
      title: dupTitle,
      instruction: src.instruction || "Duplicated track from Producer View.",
      status: "pending",
      required: false,
      recommendation: "optional",
      selected_in_plan: true,
      active: true,
      // Duplicates come from Console; without this they defaulted to 'ai' (Booth-owned).
      plan_source: "console",
      start_ms: src.start_ms ?? 0,
      end_ms: src.end_ms ?? (src.start_ms ?? 0) + 8000,
      priority: 0,
      metadata: {
        // Never copy the source's clip layout / take state: it references the source's takes.
        ...stripDuplicateMetadata(srcMeta),
        plan_source: "console",
        duplicated_from: src.id,
        duplicated_at: new Date().toISOString(),
      },
    };

    let data: Record<string, unknown> | null = null;
    let dbError: { message?: string } | null = null;
    {
      const res = await supabase.from("recording_tasks").insert(row).select("*").single();
      data = res.data as Record<string, unknown> | null;
      dbError = res.error;
    }
    if (dbError) {
      const slim = {
        project_id: projectId,
        type: row.type,
        title: dupTitle,
        instruction: row.instruction,
        status: "pending",
        required: false,
        start_ms: row.start_ms,
        end_ms: row.end_ms,
      };
      const res2 = await supabase.from("recording_tasks").insert(slim).select("*").single();
      data = res2.data as Record<string, unknown> | null;
      dbError = res2.error;
    }
    if (dbError || !data) {
      console.error("[duplicate-track]", dbError);
      return NextResponse.json({ error: "Could not duplicate track" }, { status: 500 });
    }

    const newId = data.id as string;

    // Source takes: the takes referenced by the source's console_clips (owned by the
    // source task), else the selected take(s), else the newest take. Each one gets its
    // OWN recordings row on the duplicate so edits never touch the original's takes.
    const { data: srcRecsRaw } = await supabase
      .from("recordings")
      .select("*")
      .eq("task_id", src.id)
      .order("created_at", { ascending: true });
    const srcRecs = (Array.isArray(srcRecsRaw) ? srcRecsRaw : []) as Record<string, unknown>[];
    const withAudio = srcRecs.filter((r) => typeof r.id === "string" && Boolean(r.audio_path));
    const srcClips: unknown[] = Array.isArray(srcMeta.console_clips) ? (srcMeta.console_clips as unknown[]) : [];
    const clipRefs = new Set(
      clipRecordingIds(
        srcClips.filter((c): c is { recording_id?: string | null } => Boolean(c) && typeof c === "object")
      )
    );
    let sourceTakes = withAudio.filter((r) => clipRefs.has(r.id as string));
    if (!sourceTakes.length) sourceTakes = withAudio.filter((r) => r.is_selected === true);
    if (!sourceTakes.length && withAudio.length) sourceTakes = [withAudio[withAudio.length - 1]];

    const COPY_COLS = [
      "user_id",
      "duration_ms",
      "content_type",
      "timeline_start_ms",
      "timeline_end_ms",
      "recording_offset_ms",
      "placement_start_ms",
    ] as const;
    const idMap = new Map<string, string>();
    const newTakes: Record<string, unknown>[] = [];
    let takeNumber = 1;
    for (const rec of sourceTakes) {
      const srcRecId = rec.id as string;
      const recMeta: Record<string, unknown> =
        rec.metadata && typeof rec.metadata === "object" && !Array.isArray(rec.metadata)
          ? { ...(rec.metadata as Record<string, unknown>) }
          : {};
      recMeta.duplicated_from_recording_id = srcRecId;
      const full: Record<string, unknown> = {
        task_id: newId,
        project_id: projectId,
        // Shared file is intentional: nothing deletes storage objects.
        audio_path: rec.audio_path,
        status: rec.status || "ready",
        is_selected: true,
        take_number: takeNumber,
        metadata: recMeta,
      };
      for (const k of COPY_COLS) {
        if (rec[k] != null) full[k] = rec[k];
      }
      let inserted: Record<string, unknown> | null = null;
      {
        const res = await supabase.from("recordings").insert(full).select("*").single();
        if (!res.error && res.data) inserted = res.data as Record<string, unknown>;
      }
      if (!inserted) {
        // Schema-resilient fallback (legacy column set)
        const slim: Record<string, unknown> = {
          task_id: newId,
          project_id: projectId,
          audio_path: rec.audio_path,
          status: rec.status || "ready",
          metadata: recMeta,
        };
        if (rec.duration_ms != null) slim.duration_ms = rec.duration_ms;
        if (rec.content_type) slim.content_type = rec.content_type;
        const res2 = await supabase.from("recordings").insert(slim).select("*").single();
        if (!res2.error && res2.data) {
          inserted = res2.data as Record<string, unknown>;
        } else {
          console.warn("[duplicate-track] recording copy failed", srcRecId, res2.error?.message);
        }
      }
      if (inserted && typeof inserted.id === "string") {
        idMap.set(srcRecId, inserted.id);
        newTakes.push(inserted);
        takeNumber += 1;
      }
    }

    // Rebuild the duplicate's clip layout against its NEW takes with fresh clip ids.
    const consoleClips = remapDuplicateClips(srcClips, idMap, () => randomUUID());

    if (newTakes.length) {
      const baseMeta: Record<string, unknown> =
        data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata)
          ? { ...(data.metadata as Record<string, unknown>) }
          : {};
      const upd: Record<string, unknown> = { status: "completed" };
      if (consoleClips.length) {
        baseMeta.console_clips = consoleClips;
        upd.metadata = baseMeta;
      } else if (typeof srcMeta.media_offset_ms === "number" && Number.isFinite(srcMeta.media_offset_ms)) {
        // Single-region track (no clip list): keep the source's non-destructive crop so the
        // copy sounds the same. It references no recording, so it is safe to carry over.
        baseMeta.media_offset_ms = srcMeta.media_offset_ms;
        upd.metadata = baseMeta;
      }
      const { error: updErr } = await supabase.from("recording_tasks").update(upd).eq("id", newId);
      if (updErr) {
        console.warn("[duplicate-track] task update failed", updErr.message);
        await supabase.from("recording_tasks").update({ status: "completed" }).eq("id", newId);
        data = { ...data, status: "completed" };
      } else {
        data = { ...data, status: "completed", ...(upd.metadata ? { metadata: baseMeta } : {}) };
      }
    }

    return NextResponse.json(
      {
        task: data,
        duplicated: true,
        takes: newTakes,
        console_clips: consoleClips,
        recording_id_map: Object.fromEntries(idMap),
      },
      { status: 201 }
    );
  }

  const start = Math.round(parsed.data.start_ms);
  const end = Math.round(parsed.data.end_ms ?? start + 8000);
  if (end <= start) {
    return NextResponse.json({ error: "end_ms must be after start_ms" }, { status: 400 });
  }

  const type = parsed.data.type;
  const title =
    parsed.data.title ||
    (type === "custom" ? "Custom track" : type.replace(/_/g, " "));

  const requestedSource =
    parsed.data.plan_source ||
    (projectPlanMode === "scratch" ? "scratch" : "console");
  // Once Console owns the song, every new part is Console-owned.
  const planSource =
    projectEditMode === "console" && !isConsoleOwned(requestedSource) ? "console" : requestedSource;

  const row: Record<string, unknown> = {
    project_id: projectId,
    type,
    title,
    instruction:
      parsed.data.instruction ||
      "Artist-added track from Console. Upload or record a take for this layer.",
    status: "pending",
    required: false,
    recommendation: "optional",
    selected_in_plan: true,
    // Must be active so session-preview / Produce keep the track after refresh.
    // active:false caused uploaded vocals to vanish on reload (beat-only playback).
    active: true,
    plan_source: planSource,
    start_ms: start,
    end_ms: end,
    priority: 0,
    // Drive yellow section banners from the name the artist typed
    metadata: { section_label: title, plan_source: planSource },
  };

  // Schema-resilient insert
  let data: Record<string, unknown> | null = null;
  let dbError: { message?: string } | null = null;
  {
    const res = await supabase.from("recording_tasks").insert(row).select("*").single();
    data = res.data as Record<string, unknown> | null;
    dbError = res.error;
  }
  if (dbError) {
    // Retry without optional columns some schemas lack
    const slim = {
      project_id: projectId,
      type,
      title,
      instruction: row.instruction,
      status: "pending",
      required: false,
      start_ms: start,
      end_ms: end,
    };
    const res2 = await supabase.from("recording_tasks").insert(slim).select("*").single();
    data = res2.data as Record<string, unknown> | null;
    dbError = res2.error;
  }
  if (dbError || !data) {
    console.error("[custom-track create]", dbError);
    return NextResponse.json({ error: "Could not create track" }, { status: 500 });
  }

  return NextResponse.json({ task: data }, { status: 201 });
}
