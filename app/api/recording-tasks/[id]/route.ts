import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { resolveProjectAccess } from "@/lib/sessions/project-access";
import { createServiceClient } from "@/lib/supabase/server";
import { canConsoleTouch, isBoothOwned, normalizeEditMode, taskPlanSource } from "@/lib/edit-ownership";
import { syncedRelabelMetadata } from "@/lib/ap-engine/roles";
import {
  clipRecordingIds,
  filterOwnedClipRecordingIds,
  localClipKeys,
  planClipSelection,
  pushClipsHistory,
  resolveLocalClipIds,
} from "@/lib/console/clip-ownership";

type Ctx = { params: Promise<{ id: string }> };

/** Phase 4 — per-track monitor/production FX (decision-map compatible) */
const TrackFxSchema = z.object({
  gainDb: z.number().min(-24).max(24).optional(),
  eqLowDb: z.number().min(-12).max(12).optional(),
  eqMidDb: z.number().min(-12).max(12).optional(),
  eqHighDb: z.number().min(-12).max(12).optional(),
  compress: z.number().min(0).max(1).optional(),
  reverb: z.number().min(0).max(1).optional(),
  delay: z.number().min(0).max(1).optional(),
  saturation: z.number().min(0).max(1).optional(),
  pan: z.number().min(-1).max(1).optional(),
  width: z.number().min(0).max(1).optional(),
  air: z.number().min(0).max(1).optional(),
  rotorMix: z.number().min(0).max(1).optional(),
  rotorSpeed: z.number().min(0).max(1).optional(),
  rotorDepth: z.number().min(0).max(1).optional(),
  rotorWarmth: z.number().min(0).max(1).optional(),
  rotorFast: z.number().min(0).max(1).optional(),
  springMix: z.number().min(0).max(1).optional(),
  springDelay: z.number().min(0).max(1).optional(),
  springTension: z.number().min(0).max(1).optional(),
  springDamp: z.number().min(0).max(1).optional(),
  springMod: z.number().min(0).max(1).optional(),
  deEss: z.number().min(0).max(1).optional(),
  gate: z.number().min(0).max(1).optional(),
  noiseReduce: z.number().min(0).max(1).optional(),
  voiceChanger: z.number().min(0).max(1).optional(),
  voicePitchSemis: z.number().min(-12).max(12).optional(),
  voiceCharacter: z.number().min(0).max(6).optional(),
  highPassHz: z.number().min(0).max(12000).optional(),
  lowPassHz: z.number().min(0).max(20000).optional(),
  limiter: z.number().min(0).max(1).optional(),
  chorus: z.number().min(0).max(1).optional(),
  telephone: z.number().min(0).max(1).optional(),
  doubler: z.number().min(0).max(1).optional(),
  slapDelay: z.number().min(0).max(1).optional(),
  plateReverb: z.number().min(0).max(1).optional(),
  phraseCleanup: z.number().min(0).max(1).optional(),
}).passthrough();

const ConsoleClipSchema = z.object({
  id: z.string().min(1),
  start_ms: z.number().min(0),
  end_ms: z.number().min(0),
  recording_id: z.string().nullable().optional(),
  /** Non-destructive crop: ms into the source audio where playback begins */
  offset_ms: z.number().min(0).optional(),
});

/** Planner task types (lowercase, see lib/production-planner.ts toDbTaskType). */
const RELABEL_TASK_TYPES = [
  "lead",
  "double",
  "high_harmony",
  "low_harmony",
  "background",
  "choir",
  "call_response",
  "adlib",
  "hum",
  "chant",
  "whisper",
  "texture",
  "spoken",
  "transition",
  "sustain",
  "emotional_take",
  "intro_vocal",
  "outro_vocal",
] as const;

const RELABEL_ROLE_NAMES: Record<string, string> = {
  lead: "Lead",
  double: "Double",
  high_harmony: "Harmony",
  low_harmony: "Low harmony",
  background: "Background",
  choir: "Choir",
  call_response: "Call & response",
  adlib: "Adlib",
  hum: "Hum",
  chant: "Chant",
  whisper: "Whisper",
  texture: "Texture",
  spoken: "Spoken",
  transition: "Transition",
  sustain: "Sustain",
  emotional_take: "Emotional take",
  intro_vocal: "Intro vocal",
  outro_vocal: "Outro vocal",
};

/** Keys that make up a "What is this take?" relabel request. */
const RELABEL_KEYS = new Set(["type", "section_label", "vocal_scope", "title"]);

const PatchSchema = z.object({
  /** Relabel: what this take is (planner type). */
  type: z.enum(RELABEL_TASK_TYPES).optional(),
  /** Relabel: section the take belongs to (metadata.section_label). */
  section_label: z.string().trim().max(60).nullable().optional(),
  /** Relabel: whole song in one take vs one section (metadata.vocal_scope). */
  vocal_scope: z.enum(["full_song", "section"]).optional(),
  start_ms: z.number().min(0).optional(),
  end_ms: z.number().min(0).optional(),
  status: z.enum(["completed", "pending", "skipped", "cancelled"]).optional(),
  /** Hide from active plan / Console without hard-deleting history */
  selected_in_plan: z.boolean().optional(),
  active: z.boolean().optional(),
  /** Display name in Console — optional custom track title */
  title: z.string().trim().min(1).max(80).optional(),
  track_fx: TrackFxSchema.optional(),
  track_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  /** DAW split regions on this track (same lane, multiple clips) */
  console_clips: z.array(ConsoleClipSchema).optional(),
  /** Console "Delete" on a whole recording: no take stays selected on this track */
  clear_takes: z.boolean().optional(),
  /** Console undo of a delete: this take is the track's selected take again */
  restore_recording_id: z.string().uuid().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

function asFxObject(v: unknown): Record<string, unknown> {
  if (v && typeof v === "object" && !Array.isArray(v)) return { ...(v as Record<string, unknown>) };
  return {};
}

/**
 * PATCH recording task timing / status / track_fx / track_color.
 * Canonical FX + color live on recording_tasks.track_fx and track_color columns.
 * metadata.* is dual-written for legacy readers only.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const { user, supabase: userClient, error } = await requireUser();
  if (error || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await ctx.params;
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = PatchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  // "What is this take?" — a request carrying only relabel fields (plus optional title).
  // Relabel is allowed on any part the user can edit, including Booth parts that are
  // otherwise locked after Open in Console (it changes no audio or clip placement).
  const hasRelabelFields =
    parsed.data.type !== undefined ||
    parsed.data.section_label !== undefined ||
    parsed.data.vocal_scope !== undefined;
  const isRelabelOnly =
    hasRelabelFields &&
    Object.entries(parsed.data).every(([k, v]) => v === undefined || RELABEL_KEYS.has(k));

  const service = createServiceClient();
  type TaskRow = {
    id: string;
    project_id: string;
    start_ms: number | null;
    end_ms: number | null;
    status: string | null;
    type: string | null;
    metadata: unknown;
    track_fx?: unknown;
    track_color?: string | null;
  };
  let task: TaskRow | null = null;

  {
    const res = await service
      .from("recording_tasks")
      .select("id, project_id, start_ms, end_ms, status, type, metadata, track_fx, track_color")
      .eq("id", id)
      .maybeSingle();
    if (!res.error && res.data) {
      task = res.data as TaskRow;
    } else {
      const fallback = await service
        .from("recording_tasks")
        .select("id, project_id, start_ms, end_ms, status, type, metadata")
        .eq("id", id)
        .maybeSingle();
      if (fallback.error || !fallback.data) {
        return NextResponse.json({ error: "Task not found" }, { status: 404 });
      }
      task = fallback.data as TaskRow;
    }
  }

  if (!task) {
    return NextResponse.json({ error: "Task not found" }, { status: 404 });
  }

  const access = await resolveProjectAccess(userClient, user.id, task.project_id, "edit");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { data: project } = await service
    .from("projects")
    .select("*")
    .eq("id", task.project_id)
    .maybeSingle();
  if (!project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Ownership: once Console owns a song, Booth parts are frozen; Console clip
  // edits only ever touch Console-owned parts. Relabel-only requests skip the lock.
  if (!isRelabelOnly) {
    const editMode = normalizeEditMode((project as { edit_mode?: string | null }).edit_mode);
    const { data: srcRow } = await service
      .from("recording_tasks")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    const planSource = taskPlanSource(
      (srcRow || { metadata: task.metadata }) as { plan_source?: string | null; metadata?: unknown }
    );
    if (editMode === "console" && isBoothOwned(planSource)) {
      return NextResponse.json(
        { error: "This Booth part is locked because the song moved to Console." },
        { status: 409 }
      );
    }
    if ((parsed.data.console_clips || parsed.data.clear_takes || parsed.data.restore_recording_id) && !canConsoleTouch(editMode, planSource)) {
      return NextResponse.json(
        { error: "Clip edits are only allowed on Console tracks after Open in Console." },
        { status: 409 }
      );
    }
  }

  // Ownership guard: a clip may only drive selection / placement of takes that belong to
  // THIS task. A duplicated track used to carry clips pointing at the source track's takes,
  // so saving the duplicate rewrote (and truncated) the original's recordings.
  //
  // Defence in depth for split races: a client layout may still carry placeholder ids
  // ("local-L-…"/"local-R-…") for split halves whose uploads had not returned yet. Map them to
  // this task's recordings by metadata.client_clip_id; if any cannot be resolved, keep the
  // previously saved layout instead of persisting ids that reference nothing.
  let incomingClips = parsed.data.console_clips;
  let keepPrevLayout = false;
  if (incomingClips && incomingClips.length > 0) {
    const localKeys = localClipKeys(incomingClips);
    if (localKeys.length > 0) {
      const clientMap = new Map<string, string>();
      try {
        const { data: recRows, error: recErr } = await service
          .from("recordings")
          .select("id, metadata")
          .eq("task_id", id);
        if (recErr) {
          console.error("[recording-tasks PATCH] local clip id lookup", recErr);
        } else if (Array.isArray(recRows)) {
          const wanted = new Set(localKeys);
          for (const row of recRows as Array<{ id?: unknown; metadata?: unknown }>) {
            const rid = typeof row?.id === "string" ? row.id : "";
            const meta =
              row?.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
                ? (row.metadata as Record<string, unknown>)
                : null;
            const cid = meta && typeof meta.client_clip_id === "string" ? meta.client_clip_id : "";
            if (rid && cid && wanted.has(cid)) clientMap.set(cid, rid);
          }
        }
      } catch (e) {
        console.error("[recording-tasks PATCH] local clip id lookup", e);
      }
      const resolved = resolveLocalClipIds(incomingClips, clientMap);
      if (resolved.unresolved.length > 0) {
        console.warn(
          "[recording-tasks PATCH] unresolved local clip ids; keeping previous clip layout",
          id,
          resolved.unresolved
        );
        keepPrevLayout = true;
      } else {
        incomingClips = resolved.clips;
      }
    }
  }

  let ownedClipRecordingIds: string[] = [];
  if (!keepPrevLayout && incomingClips && incomingClips.length > 0) {
    const referenced = clipRecordingIds(incomingClips);
    if (referenced.length > 0) {
      let ownedRows: string[] = [];
      try {
        const { data: ownRows, error: ownErr } = await service
          .from("recordings")
          .select("id")
          .eq("task_id", id)
          .in("id", referenced);
        if (ownErr) {
          console.error("[recording-tasks PATCH] clip ownership lookup", ownErr);
        } else if (Array.isArray(ownRows)) {
          ownedRows = (ownRows as Array<{ id?: unknown }>)
            .map((r) => (typeof r?.id === "string" ? r.id : ""))
            .filter((v) => v.length > 0);
        }
      } catch (e) {
        console.error("[recording-tasks PATCH] clip ownership lookup", e);
      }
      const split = filterOwnedClipRecordingIds(incomingClips, ownedRows);
      ownedClipRecordingIds = split.owned;
      if (split.foreign.length > 0) {
        console.warn(
          "[recording-tasks PATCH] ignoring clip recording_ids not owned by task",
          id,
          split.foreign
        );
      }
    }
    // Selection rule: exactly the takes referenced by the saved clips that belong to this
    // task. A non-empty layout that references none of them would leave the track with
    // clips but no selected take — keep the previous layout instead.
    const plan = planClipSelection(incomingClips, ownedClipRecordingIds);
    if (!plan.ok) {
      console.warn(
        "[recording-tasks PATCH] clip layout references no take of this task; keeping previous clip layout",
        id
      );
      keepPrevLayout = true;
      ownedClipRecordingIds = [];
    } else {
      ownedClipRecordingIds = plan.select;
    }
  }
  /** The clip layout that will actually be saved (undefined = leave the saved layout alone). */
  const effectiveClips = keepPrevLayout ? undefined : incomingClips;
  const hasEffectiveClips = Boolean(effectiveClips && effectiveClips.length > 0);
  // clear_takes only applies when the incoming clip list keeps no take of this track.
  const effectiveClearTakes =
    parsed.data.clear_takes === true && !keepPrevLayout && ownedClipRecordingIds.length === 0;
  // A clip layout drives selection; restore_recording_id only applies to single-region tracks.
  const effectiveRestoreId = hasEffectiveClips || keepPrevLayout ? undefined : parsed.data.restore_recording_id;

  const patch: Record<string, unknown> = {};
  // When the layout is rejected its span is rejected too (it describes unresolved clips).
  if (parsed.data.start_ms !== undefined && !keepPrevLayout) patch.start_ms = Math.round(parsed.data.start_ms);
  if (parsed.data.end_ms !== undefined && !keepPrevLayout) patch.end_ms = Math.round(parsed.data.end_ms);
  if (parsed.data.status !== undefined) patch.status = parsed.data.status;
  if (parsed.data.selected_in_plan !== undefined) {
    (patch as Record<string, unknown>).selected_in_plan = parsed.data.selected_in_plan;
  }
  if (parsed.data.active !== undefined) {
    (patch as Record<string, unknown>).active = parsed.data.active;
  }
  if (parsed.data.title !== undefined) patch.title = parsed.data.title;

  const prevMeta =
    task.metadata && typeof task.metadata === "object" && !Array.isArray(task.metadata)
      ? ({ ...(task.metadata as Record<string, unknown>) } as Record<string, unknown>)
      : ({} as Record<string, unknown>);

  if (parsed.data.track_fx) {
    const base = asFxObject(task.track_fx != null ? task.track_fx : prevMeta.track_fx);
    const merged = { ...base, ...parsed.data.track_fx };
    patch.track_fx = merged;
    prevMeta.track_fx = merged;
    prevMeta.track_fx_source = "producer_view";
    prevMeta.track_fx_updated_at = new Date().toISOString();
    patch.metadata = prevMeta;
  }

  if (parsed.data.track_color) {
    patch.track_color = parsed.data.track_color;
    prevMeta.track_color = parsed.data.track_color;
    patch.metadata = prevMeta;
  }

  if (effectiveClips) {
    // Safety net: keep the last 20 clip layouts so a bad save can be recovered.
    if (Array.isArray(prevMeta.console_clips)) {
      prevMeta.console_clips_history = pushClipsHistory(
        prevMeta.console_clips,
        prevMeta.console_clips_history,
        20
      );
    }
    prevMeta.console_clips = effectiveClips;
    patch.metadata = prevMeta;
  }
  if (effectiveClearTakes) {
    prevMeta.takes_cleared = true;
    patch.metadata = prevMeta;
  } else if (
    prevMeta.takes_cleared &&
    (effectiveRestoreId || ownedClipRecordingIds.length > 0)
  ) {
    delete prevMeta.takes_cleared;
    patch.metadata = prevMeta;
  }
  if (parsed.data.metadata && typeof parsed.data.metadata === "object") {
    // The clip layout may only change through console_clips (which is validated above).
    const metaPatch = { ...parsed.data.metadata };
    delete metaPatch.console_clips;
    delete metaPatch.console_clips_history;
    Object.assign(prevMeta, metaPatch);
    patch.metadata = prevMeta;
  }

  // Relabel ("What is this take?"): type column + section_label / vocal_scope / role_user_set,
  // plus every derived metadata field (production_type, layer_role, vocal_part,
  // parent_section_label, category, depends_on_lead) so no stale role survives.
  // Audio placement is never moved by a relabel.
  if (hasRelabelFields) {
    const nextType =
      parsed.data.type ?? (typeof task.type === "string" && task.type ? task.type.toLowerCase() : "lead");
    if (parsed.data.type !== undefined) patch.type = parsed.data.type;
    if (parsed.data.section_label !== undefined) {
      if (parsed.data.section_label === null || parsed.data.section_label === "") {
        delete prevMeta.section_label;
      } else {
        prevMeta.section_label = parsed.data.section_label;
      }
    }
    if (parsed.data.vocal_scope !== undefined) prevMeta.vocal_scope = parsed.data.vocal_scope;
    const nextScope =
      parsed.data.vocal_scope ??
      (typeof prevMeta.vocal_scope === "string" ? prevMeta.vocal_scope : undefined);
    // Full-song takes have no section: clear the stale label (placement untouched).
    if (nextScope === "full_song") delete prevMeta.section_label;
    const sync = syncedRelabelMetadata(
      nextType,
      typeof prevMeta.section_label === "string" ? prevMeta.section_label : null,
      nextScope
    );
    prevMeta.production_type = sync.production_type;
    prevMeta.layer_role = sync.layer_role;
    prevMeta.vocal_part = sync.vocal_part;
    if (sync.parent_section_label === null) {
      delete prevMeta.parent_section_label;
      delete prevMeta.parent_section_type;
    } else {
      if (prevMeta.parent_section_label !== sync.parent_section_label) {
        delete prevMeta.parent_section_type;
      }
      prevMeta.parent_section_label = sync.parent_section_label;
    }
    prevMeta.category = sync.category;
    prevMeta.depends_on_lead = sync.depends_on_lead;
    if ("console_plan_role" in prevMeta) {
      if (nextType === "lead" || nextType === "double" || nextType === "adlib") {
        prevMeta.console_plan_role = nextType;
      } else {
        delete prevMeta.console_plan_role;
      }
    }
    prevMeta.role_user_set = true;
    prevMeta.role_user_set_at = new Date().toISOString();
    patch.metadata = prevMeta;

    if (parsed.data.title === undefined) {
      const roleName = RELABEL_ROLE_NAMES[nextType] || "Vocal";
      const scope =
        parsed.data.vocal_scope ?? (typeof prevMeta.vocal_scope === "string" ? prevMeta.vocal_scope : undefined);
      const section =
        typeof prevMeta.section_label === "string" && prevMeta.section_label.trim()
          ? prevMeta.section_label.trim()
          : "";
      const autoTitle =
        scope === "full_song" ? `Full song - ${roleName}` : section ? `${section} ${roleName}` : roleName;
      patch.title = autoTitle.slice(0, 80);
    }
  }

  if (patch.start_ms != null && patch.end_ms != null && (patch.end_ms as number) <= (patch.start_ms as number)) {
    return NextResponse.json({ error: "end_ms must be after start_ms" }, { status: 400 });
  }
  const nextStart = (patch.start_ms as number | undefined) ?? task.start_ms ?? 0;
  const nextEnd = (patch.end_ms as number | undefined) ?? task.end_ms ?? nextStart + 1000;
  if (nextEnd <= nextStart) {
    return NextResponse.json({ error: "end_ms must be after start_ms" }, { status: 400 });
  }

  let updated: Record<string, unknown> | null = null;
  let upErr: { message?: string; code?: string } | null = null;
  {
    const res = await service
      .from("recording_tasks")
      .update(patch)
      .eq("id", id)
      .select("id, start_ms, end_ms, status, type, title, metadata, track_fx, track_color")
      .single();
    updated = res.data as Record<string, unknown> | null;
    upErr = res.error;
  }

  if (upErr && (parsed.data.track_fx || parsed.data.track_color)) {
    const metaOnly: Record<string, unknown> = {};
    if (parsed.data.start_ms !== undefined) metaOnly.start_ms = Math.round(parsed.data.start_ms);
    if (parsed.data.end_ms !== undefined) metaOnly.end_ms = Math.round(parsed.data.end_ms);
    if (parsed.data.status !== undefined) metaOnly.status = parsed.data.status;
    if (parsed.data.title !== undefined) metaOnly.title = parsed.data.title;
    if (patch.metadata) metaOnly.metadata = patch.metadata;
    if (Object.keys(metaOnly).length) {
      const res2 = await service
        .from("recording_tasks")
        .update(metaOnly)
        .eq("id", id)
        .select("id, start_ms, end_ms, status, type, title, metadata")
        .single();
      if (!res2.error) {
        return NextResponse.json({
          task: res2.data,
          warning:
            "track_fx/track_color columns unavailable — persisted on metadata only until migration is applied",
        });
      }
    }
    console.error("[recording-tasks PATCH]", upErr);
    return NextResponse.json({ error: "Could not update task" }, { status: 500 });
  }
  if (
    upErr &&
    (parsed.data.selected_in_plan !== undefined || parsed.data.active !== undefined)
  ) {
    const slim = { ...patch };
    delete slim.selected_in_plan;
    delete slim.active;
    const res3 = await service
      .from("recording_tasks")
      .update(slim)
      .eq("id", id)
      .select("id, start_ms, end_ms, status, type, title, metadata, track_fx, track_color")
      .single();
    if (!res3.error) {
      updated = res3.data as Record<string, unknown> | null;
      upErr = null;
    }
  }

  if (upErr) {
    console.error("[recording-tasks PATCH]", upErr);
    return NextResponse.json({ error: "Could not update task" }, { status: 500 });
  }

  // Console free-move: keep recording placement in sync with the clip position.
  // session-preview / Produce resolve placement from the recording row first; if we
  // only update task.start_ms the clip snaps back to 0 (or the original section).
  // Multi-clip layouts place each clip's own take below; moving "the selected take" to the
  // layer start here would clobber one of the split takes' placement.
  if ((patch.start_ms !== undefined || patch.end_ms !== undefined) && !hasEffectiveClips) {
    try {
      await syncRecordingPlacementForTask(service, id, nextStart, nextEnd);
    } catch (e) {
      console.error("[recording-tasks PATCH] placement sync", e);
    }
  }

  // Deleting a whole recording in the Console only cleared the lane locally; the take stayed
  // selected, so session-preview, the task audio route and Produce restored it on reload.
  if (effectiveClearTakes) {
    try {
      await service.from("recordings").update({ is_selected: false }).eq("task_id", id);
    } catch (e) {
      console.error("[recording-tasks PATCH] clear takes", e);
    }
  } else if (effectiveRestoreId) {
    try {
      const rid = effectiveRestoreId;
      const { data: own } = await service
        .from("recordings")
        .select("id")
        .eq("id", rid)
        .eq("task_id", id)
        .maybeSingle();
      if (own) {
        await service.from("recordings").update({ is_selected: false }).eq("task_id", id).neq("id", rid);
        await service.from("recordings").update({ is_selected: true }).eq("id", rid);
      }
    } catch (e) {
      console.error("[recording-tasks PATCH] restore take", e);
    }
  }

  // Per-clip placements after a DAW split (same track, multiple recordings)
  if (effectiveClips && effectiveClips.length > 0) {
    // The Console clip list is the source of truth for which takes are on this track.
    // Takes that were split or deleted off the timeline must stop being selected,
    // otherwise session-preview, Produce and the next reload bring them back.
    const keepIds = ownedClipRecordingIds;
    if (keepIds.length > 0) {
      try {
        await service
          .from("recordings")
          .update({ is_selected: false })
          .eq("task_id", id)
          .not("id", "in", `(${keepIds.join(",")})`);
        await service.from("recordings").update({ is_selected: true }).eq("task_id", id).in("id", keepIds);
      } catch (e) {
        console.error("[recording-tasks PATCH] clip selection sync", e);
      }
    }
    const ownedSet = new Set(keepIds);
    for (const clip of effectiveClips) {
      const rid = clip.recording_id;
      if (!rid || !ownedSet.has(rid)) continue;
      try {
        await syncRecordingPlacementById(service, id, rid, clip.start_ms, clip.end_ms);
      } catch (e) {
        console.error("[recording-tasks PATCH] clip placement", rid, e);
      }
    }
  }

  return NextResponse.json({
    task: updated,
    console_clips: effectiveClips ?? null,
    ...(keepPrevLayout
      ? {
          kept_previous_layout: true,
          warning:
            "Clip layout not saved: it referenced split pieces that are not saved on this track yet.",
        }
      : {}),
  });
}

/**
 * Artist dragged a clip on the Console timeline → vocal file sample 0 maps to startMs.
 * Zero the capture offset so resolvePlacementStartMs returns the new song position.
 */
async function syncRecordingPlacementForTask(
  service: ReturnType<typeof createServiceClient>,
  taskId: string,
  startMs: number,
  endMs: number
) {
  type RecRow = { id: string; metadata?: unknown; is_selected?: boolean | null };
  const selects = [
    "id, metadata, is_selected",
    "id, metadata",
    "id",
  ];
  let recs: RecRow[] = [];
  for (const cols of selects) {
    const { data, error } = await service
      .from("recordings")
      .select(cols)
      .eq("task_id", taskId)
      .order("take_number", { ascending: false });
    if (!error && Array.isArray(data) && data.length) {
      const parsed: RecRow[] = [];
      for (const row of data as unknown[]) {
        if (!row || typeof row !== "object") continue;
        const r = row as Record<string, unknown>;
        const id = typeof r.id === "string" ? r.id : null;
        if (!id) continue;
        parsed.push({
          id,
          metadata: r.metadata,
          is_selected: typeof r.is_selected === "boolean" ? r.is_selected : null,
        });
      }
      if (parsed.length) {
        recs = parsed;
        break;
      }
    }
  }
  if (!recs.length) return;

  const target =
    recs.find((r) => r.is_selected === true) ||
    recs[0];
  if (!target?.id) return;

  const prevMeta =
    target.metadata && typeof target.metadata === "object" && !Array.isArray(target.metadata)
      ? { ...(target.metadata as Record<string, unknown>) }
      : {};
  prevMeta.placement_start_ms = startMs;
  prevMeta.recording_offset_ms = 0;
  prevMeta.console_placed = true;
  prevMeta.console_placed_at = new Date().toISOString();

  const attempts: Record<string, unknown>[] = [
    {
      timeline_start_ms: startMs,
      timeline_end_ms: endMs,
      recording_offset_ms: 0,
      metadata: prevMeta,
    },
    {
      timeline_start_ms: startMs,
      timeline_end_ms: endMs,
      metadata: prevMeta,
    },
    { metadata: prevMeta },
  ];
  for (const patch of attempts) {
    const { error } = await service.from("recordings").update(patch).eq("id", target.id);
    if (!error) return;
  }
}

/** Place a specific recording (split clip) on the song timeline. Only touches takes of `taskId`. */
async function syncRecordingPlacementById(
  service: ReturnType<typeof createServiceClient>,
  taskId: string,
  recordingId: string,
  startMs: number,
  endMs: number
) {
  const { data: row } = await service
    .from("recordings")
    .select("id, metadata")
    .eq("id", recordingId)
    .eq("task_id", taskId)
    .maybeSingle();
  if (!row?.id) return;
  const prevMeta =
    row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
      ? { ...(row.metadata as Record<string, unknown>) }
      : {};
  prevMeta.placement_start_ms = startMs;
  prevMeta.recording_offset_ms = 0;
  prevMeta.console_placed = true;
  prevMeta.console_placed_at = new Date().toISOString();
  const attempts: Record<string, unknown>[] = [
    {
      timeline_start_ms: startMs,
      timeline_end_ms: endMs,
      recording_offset_ms: 0,
      metadata: prevMeta,
    },
    {
      timeline_start_ms: startMs,
      timeline_end_ms: endMs,
      metadata: prevMeta,
    },
    { metadata: prevMeta },
  ];
  for (const patch of attempts) {
    const { error } = await service
      .from("recordings")
      .update(patch)
      .eq("id", recordingId)
      .eq("task_id", taskId);
    if (!error) return;
  }
}

