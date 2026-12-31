/**
 * Collect vocal takes for AP produce — same membership + placement as session-preview.
 * Loads ALL section takes on the active plan (verse + chorus + bridge + …), not one only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  activePlanTaskIds,
  isCompletedTaskStatus,
  matchRecordingsToActivePlan,
  oneTakePerTask,
  recoverMissingTaskTakes,
  dropClearedTakes,
} from "@/lib/audio/active-plan-membership";
import { resolvePlacementStartMs } from "@/lib/audio/session-timeline";
import { downloadStorageOrUrl } from "@/lib/audio/roex-assets";
import { isStoragePath } from "@/lib/storage";
import type { ApVocalLayerInput } from "../index";
import { normalizeToInternalPcm } from "../ingestion/normalize";
import { pickBestTake, stitchBestPhrases, scoreTake } from "../production/comping";
import { encodeStereoWav } from "../dsp";
import { isChoirTitle, resolveLayerRole } from "../roles";
import { partitionTasksForProduce } from "@/lib/edit-ownership";


type RecRow = {
  id: string;
  task_id: string | null;
  audio_path: string | null;
  original_audio_path?: string | null;
  original_path?: string | null;
  processed_path?: string | null;
  is_selected?: boolean | null;
  timeline_start_ms?: number | null;
  recording_offset_ms?: number | null;
  created_at?: string | null;
  metadata?: Record<string, unknown> | null;
};

type TaskRow = {
  id: string;
  type?: string | null;
  title?: string | null;
  start_ms?: number | null;
  end_ms?: number | null;
  active?: boolean | null;
  selected_in_plan?: boolean | null;
  status?: string | null;
  /** Owner (lib/edit-ownership): present only when the column was selected */
  plan_source?: string | null;
  track_fx?: Record<string, number> | null;
  metadata?: {
    section_label?: string;
    section_id?: string;
    track_fx?: Record<string, number>;
    console_clips?: unknown;
    /** "full_song" | "section" (absent = "section") */
    vocal_scope?: string;
    /** true when the user explicitly chose task.type */
    role_user_set?: boolean;
  } | null;
};

type ConsoleClip = { recordingId: string; startMs: number; endMs: number; offsetMs: number };

/**
 * Console clips (split / trimmed / moved / deleted regions) for a task, when they are
 * usable for Produce. Returns null to fall back to automatic take selection.
 *
 * The saved clip layout is what the artist sees/hears in the Console, so it wins even
 * when the clip takes are no longer flagged is_selected. That flag gets cleared by
 * paths that are NOT an artist decision to abandon the layout — notably the
 * pre-Produce WAV-repair upload (prepareTakesForProduce), which exclusive-selects a
 * converted copy of one take and deselects every clip take on the track. Requiring
 * is_selected here made Produce render only that one selected take and silently drop
 * the majority of the Console vocals (reported 2026-12-31).
 *
 * Stale-layout guard kept for the real Booth re-pick: if NO clip take is selected and
 * a different, non-repair take is selected instead, the artist picked a new take in
 * Booth and the old split pieces must not come back.
 */
function consoleClipsForTask(
  task: TaskRow,
  recById: Map<string, RecRow>,
  taskRecs: RecRow[]
): ConsoleClip[] | null {
  const raw = (task.metadata as { console_clips?: unknown } | null | undefined)?.console_clips;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: ConsoleClip[] = [];
  for (const c of raw as Array<Record<string, unknown>>) {
    const rid = typeof c.recording_id === "string" && c.recording_id ? c.recording_id : null;
    if (!rid) return null;
    const rec = recById.get(rid);
    if (!rec || rec.task_id !== task.id || !pickPath(rec)) return null;
    const startMs = Math.max(0, Number(c.start_ms) || 0);
    const endMs = Math.max(0, Number(c.end_ms) || 0);
    if (!(endMs > startMs)) return null;
    out.push({ recordingId: rid, startMs, endMs, offsetMs: Math.max(0, Number(c.offset_ms) || 0) });
  }
  const clipIds = new Set(out.map((c) => c.recordingId));
  const anyClipSelected = taskRecs.some((r) => clipIds.has(r.id) && r.is_selected === true);
  if (!anyClipSelected) {
    const isRepair = (r: RecRow) =>
      (r.metadata as { source?: unknown } | null | undefined)?.source === "repair_wav";
    const boothPick = taskRecs.some(
      (r) => r.is_selected === true && !clipIds.has(r.id) && !isRepair(r) && pickPath(r)
    );
    if (boothPick) return null;
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

function slicePcm<P extends { left: Float32Array; right: Float32Array; sampleRate: number }>(
  pcm: P,
  offsetMs: number,
  durationMs: number
): P {
  const sr = pcm.sampleRate;
  const a = Math.min(pcm.left.length, Math.max(0, Math.round((offsetMs / 1000) * sr)));
  const b = Math.min(pcm.left.length, a + Math.max(0, Math.round((durationMs / 1000) * sr)));
  return { ...pcm, left: pcm.left.slice(a, b), right: pcm.right.slice(a, b) };
}

export type PlacementLog = {
  taskId: string;
  type: string;
  startMs: number;
  path: string;
  title?: string | null;
};

function pickPath(rec: RecRow): string | null {
  const candidates = [
    rec.original_path,
    rec.original_audio_path,
    rec.processed_path,
    rec.audio_path,
  ];
  for (const p of candidates) {
    if (!p || typeof p !== "string") continue;
    const s = p.trim();
    if (!s) continue;
    // R2 object keys (users/...) or legacy absolute URLs
    if (isStoragePath(s) || s.startsWith("http://") || s.startsWith("https://")) return s;
  }
  return null;
}


function buildTrackFx(task: TaskRow): ApVocalLayerInput["trackFx"] {
  const fxRaw =
      (task.track_fx && typeof task.track_fx === "object" ? task.track_fx : null) ||
    (task.metadata?.track_fx && typeof task.metadata.track_fx === "object"
      ? task.metadata.track_fx
      : null);
  if (!fxRaw) return null;
  return {
      // Keep every numeric Track FX value (detailed editor knobs: compressor attack,
      // reverb decay, delay time, limiter ceiling, gate hold, …). The explicit list
      // below used to be the whole object, so Produce never saw those settings.
      ...Object.fromEntries(
        Object.entries(fxRaw as Record<string, unknown>)
          .map(([k, v]) => [k, Number(v)] as const)
          .filter(([, v]) => Number.isFinite(v))
      ),
      gainDb: Number(fxRaw.gainDb) || 0,
      pan: Number(fxRaw.pan) || 0,
      eqLowDb: Number(fxRaw.eqLowDb) || 0,
      eqMidDb: Number(fxRaw.eqMidDb) || 0,
      eqHighDb: Number(fxRaw.eqHighDb) || 0,
      compress: Number(fxRaw.compress) || 0,
      reverb: Number(fxRaw.reverb) || 0,
      delay: Number(fxRaw.delay) || 0,
      saturation: Number(fxRaw.saturation) || 0,
      width: Number(fxRaw.width) || 0,
      air: Number(fxRaw.air) || 0,
      rotorMix: Number(fxRaw.rotorMix) || 0,
      rotorSpeed: Number(fxRaw.rotorSpeed) || 0,
      rotorDepth: Number(fxRaw.rotorDepth) || 0,
      rotorWarmth: Number(fxRaw.rotorWarmth) || 0,
      rotorFast: Number(fxRaw.rotorFast) || 0,
      springMix: Number(fxRaw.springMix) || 0,
      springDelay: Number(fxRaw.springDelay) || 0,
      springTension: Number(fxRaw.springTension) || 0,
      springDamp: Number(fxRaw.springDamp) || 0,
      springMod: Number(fxRaw.springMod) || 0,
      deEss: Number(fxRaw.deEss) || 0,
      autoTuneEnabled: Number(fxRaw.autoTuneEnabled) || 0,
      autoTuneAmount: Number(fxRaw.autoTuneAmount) || 0,
      autoTuneMode: Number(fxRaw.autoTuneMode) || 0,
      gate: Number(fxRaw.gate) || 0,
      noiseReduce: Number(fxRaw.noiseReduce) || 0,
      phraseCleanup: Number(fxRaw.phraseCleanup) || 0,
      voiceChanger: Number(fxRaw.voiceChanger) || 0,
      voicePitchSemis: Number(fxRaw.voicePitchSemis) || 0,
      voiceCharacter: Number(fxRaw.voiceCharacter) || 0,
      highPassHz: Number(fxRaw.highPassHz) || 0,
      lowPassHz: Number(fxRaw.lowPassHz) || 0,
      limiter: Number(fxRaw.limiter) || 0,
      chorus: Number(fxRaw.chorus) || 0,
      telephone: Number(fxRaw.telephone) || 0,
      doubler: Number(fxRaw.doubler) || 0,
      slapDelay: Number(fxRaw.slapDelay) || 0,
      plateReverb: Number(fxRaw.plateReverb) || 0,
  };
}

export async function collectVocalsForProduce(
  service: SupabaseClient,
  projectId: string,
  opts?: {
    allowedRecordingIds?: string[];
    allowedTaskIds?: string[];
    /** Console tracks the artist muted at Produce time — excluded explicitly. */
    mutedTaskIds?: string[];
    /** Console solo set at Produce time — when non-empty, only these tracks sound. */
    soloTaskIds?: string[];
  }
): Promise<{ vocals: ApVocalLayerInput[]; placementLog: PlacementLog[]; diagnostics: string[] }> {
  const diagnostics: string[] = [];
  const mutedTask = new Set(opts?.mutedTaskIds || []);
  const soloTask = new Set(opts?.soloTaskIds || []);
  // Same audibility rule as the Console mixer: a non-empty solo set isolates those
  // tracks; otherwise muted tracks are silent. Everything else in the Console sounds.
  const audible = (taskId: string) =>
    soloTask.size > 0 ? soloTask.has(taskId) : !mutedTask.has(taskId);
  const allowedRec =
    opts?.allowedRecordingIds && opts.allowedRecordingIds.length > 0
      ? new Set(opts.allowedRecordingIds)
      : null;
  const allowedTask =
    opts?.allowedTaskIds && opts.allowedTaskIds.length > 0
      ? new Set(opts.allowedTaskIds)
      : null;

  const taskSelects = [
    "id, type, title, start_ms, end_ms, status, active, selected_in_plan, section_id, plan_source, track_fx, metadata",
    "id, type, title, start_ms, end_ms, status, active, selected_in_plan, plan_source, track_fx, metadata",
    "id, type, title, start_ms, end_ms, status, active, selected_in_plan, section_id, track_fx, metadata",
    "id, type, title, start_ms, end_ms, status, active, selected_in_plan, track_fx, metadata",
    "id, type, title, start_ms, end_ms, status, track_fx, metadata",
    "id, type, title, start_ms, end_ms, status, metadata",
    "id, type, title, start_ms, end_ms, status",
  ];

  let allTasks: TaskRow[] = [];
  for (const cols of taskSelects) {
    const { data, error } = await service
      .from("recording_tasks")
      .select(cols)
      .eq("project_id", projectId)
      .order("start_ms", { ascending: true });
    if (!error && data) {
      allTasks = data as unknown as TaskRow[];
      diagnostics.push(`tasks=${allTasks.length} cols=${cols.split(",").length}`);
      break;
    }
    if (error) diagnostics.push(`tasks_err: ${error.message}`);
  }

  // Console-owned song: Produce uses exactly the parts the Console shows (Console-owned
  // only). Booth originals stay selected/active/completed after Open in Console, so
  // without this they come back in the produced song after the artist deleted their
  // Console copies. Booth-mode songs keep every task (unchanged behavior).
  let excludedOwnerTaskIds = new Set<string>();
  {
    let editMode: unknown = null;
    const { data: projRow, error: projErr } = await service
      .from("projects")
      .select("*")
      .eq("id", projectId)
      .maybeSingle();
    if (projErr) {
      diagnostics.push(`edit_mode_err: ${projErr.message}`);
    } else {
      editMode = (projRow as unknown as { edit_mode?: string | null } | null)?.edit_mode ?? null;
    }
    const ownership = partitionTasksForProduce(editMode, allTasks);
    diagnostics.push(...ownership.diagnostics);
    allTasks = ownership.kept;
    excludedOwnerTaskIds = ownership.excludedIds;
  }

  // Active plan + every completed task still on the plan (incl. legacy active:false uploads)
  const activeIds = activePlanTaskIds(allTasks);
  for (const t of allTasks) {
    if (!isCompletedTaskStatus(t.status)) continue;
    if (t.selected_in_plan === false) continue;
    if (t.status === "skipped") continue;
    activeIds.add(t.id);
  }
  let selectedTaskIds = [...activeIds];
  if (mutedTask.size > 0 || soloTask.size > 0) {
    const before = selectedTaskIds.length;
    selectedTaskIds = selectedTaskIds.filter(audible);
    diagnostics.push(
      `mute_solo applied muted=${mutedTask.size} solo=${soloTask.size} tasks ${before}->${selectedTaskIds.length}`
    );
  }
  if (allowedTask) {
    selectedTaskIds = selectedTaskIds.filter((id) => allowedTask.has(id));
    diagnostics.push(`task_allowlist applied size=${selectedTaskIds.length}`);
  }
  const tasks = allTasks.filter((t) => selectedTaskIds.includes(t.id));
  diagnostics.push(`active_plan_tasks=${selectedTaskIds.length}`);

  let recordings: RecRow[] = [];
  const recSelects = [
    "id, task_id, audio_path, original_audio_path, original_path, processed_path, is_selected, timeline_start_ms, recording_offset_ms, created_at, metadata",
    "id, task_id, audio_path, original_audio_path, original_path, is_selected, timeline_start_ms, recording_offset_ms, created_at, metadata",
    "id, task_id, audio_path, original_path, is_selected, timeline_start_ms, metadata",
    "id, task_id, audio_path, is_selected, timeline_start_ms, metadata",
    "id, task_id, audio_path, is_selected",
  ];
  for (const cols of recSelects) {
    const { data, error } = await service
      .from("recordings")
      .select(cols)
      .eq("project_id", projectId)
      .order("created_at", { ascending: false });
    if (!error && data) {
      recordings = data as unknown as RecRow[];
      if (allowedRec) {
        // The enqueue snapshot must never drop a take the saved Console clip layout
        // references (e.g. a clip recorded after an earlier enqueue): the layout the
        // artist sees is the source of truth for Produce.
        const clipReferenced = new Set<string>();
        for (const t of allTasks) {
          const raw = (t.metadata as { console_clips?: unknown } | null | undefined)
            ?.console_clips;
          if (!Array.isArray(raw)) continue;
          for (const c of raw as Array<Record<string, unknown>>) {
            if (typeof c.recording_id === "string" && c.recording_id)
              clipReferenced.add(c.recording_id);
          }
        }
        const before = recordings.length;
        recordings = recordings.filter((r) => allowedRec.has(r.id) || clipReferenced.has(r.id));
        diagnostics.push(`recording_id_allowlist ${before}->${recordings.length}`);
      }
      if (allowedTask) {
        const before = recordings.length;
        recordings = recordings.filter((r) => r.task_id && allowedTask.has(r.task_id));
        diagnostics.push(`task_id_allowlist ${before}->${recordings.length}`);
      }
      diagnostics.push(`recordings=${recordings.length}`);
      break;
    }
    if (error) diagnostics.push(`rec_err: ${error.message}`);
  }

  // Fallback: by task id if project_id column missing / empty
  if (recordings.length === 0 && selectedTaskIds.length > 0) {
    const { data } = await service
      .from("recordings")
      .select(
        "id, task_id, audio_path, original_path, original_audio_path, is_selected, timeline_start_ms, created_at, metadata"
      )
      .in("task_id", selectedTaskIds.slice(0, 80))
      .order("created_at", { ascending: false });
    if (data?.length) {
      recordings = data as unknown as RecRow[];
      diagnostics.push(`recordings_by_task=${recordings.length}`);
    }
  }

  if (excludedOwnerTaskIds.size > 0) {
    const before = recordings.length;
    recordings = recordings.filter(
      (r) => !(r.task_id && excludedOwnerTaskIds.has(r.task_id))
    );
    diagnostics.push(
      `recordings_dropped_booth_owned_in_console=${before - recordings.length}`
    );
  }

  recordings = dropClearedTakes(recordings, allTasks);
  const matched = matchRecordingsToActivePlan(allTasks, recordings);
  let takes = oneTakePerTask(matched);
  takes = recoverMissingTaskTakes({
    planTasks: allTasks,
    allRecordings: recordings,
    currentTakes: takes,
  });
  diagnostics.push(
    `takes_after_membership=${takes.length} matched=${matched.length} recordings=${recordings.length}`
  );

  // No silent fallbacks: only takes whose task is on the active plan (selected_in_plan,
  // not skipped / inactive) are ever produced. The old "expand to ALL recordings"
  // fallback pulled in takes from tasks the artist had removed from the plan.
  const planTaskSet = new Set(selectedTaskIds);
  const withPath = recordings.filter((r) => pickPath(r));
  {
    const before = takes.length;
    takes = takes.filter((t) => Boolean(t.task_id) && planTaskSet.has(t.task_id as string));
    if (takes.length !== before) {
      diagnostics.push(`takes_dropped_not_in_active_plan=${before - takes.length}`);
    }
  }
  if (takes.length === 0 && withPath.length > 0) {
    const offPlan = withPath.filter((r) => !r.task_id || !planTaskSet.has(r.task_id)).length;
    diagnostics.push(
      `no_takes_on_active_plan recordings_with_path=${withPath.length} off_plan=${offPlan} — not falling back to off-plan recordings`
    );
  }
  if (recordings.length > 0 && withPath.length === 0) {
    diagnostics.push(
      "recordings_rows_exist_but_no_usable_audio_path — takes may not have finished upload/complete"
    );
  }

  const taskById = new Map(allTasks.map((t) => [t.id, t]));
  const vocals: ApVocalLayerInput[] = [];
  const placementLog: PlacementLog[] = [];

  // Group ALL project recordings by task for automatic comping (best take / phrase stitch)
  const byTask = new Map<string, RecRow[]>();
  for (const r of recordings) {
    if (!pickPath(r)) continue;
    // Only recordings whose task is on the active plan (never orphan / off-plan takes)
    if (!r.task_id || !planTaskSet.has(r.task_id)) continue;
    const tid = r.task_id;
    const list = byTask.get(tid) || [];
    list.push(r);
    byTask.set(tid, list);
  }
  // Ensure every membership take is represented
  for (const t of takes) {
    const tid = (t.task_id || t.id) as string;
    if (!byTask.has(tid)) byTask.set(tid, [t]);
  }

  const recById = new Map(recordings.map((r) => [r.id, r]));

  for (const [tid, recs] of byTask) {
    const task =
      taskById.get(tid) ||
      ({
        id: tid,
        // Missing task row: purpose is unknown — never fabricate a lead.
        type: null,
        title: null,
        start_ms: null,
        end_ms: null,
      } as TaskRow);
    if (!taskById.has(tid)) {
      diagnostics.push(`missing_task_row task=${tid} purpose=unknown conservative_treatment`);
    }

    // Prefer selected first, then newest — max 3 candidates
    const sorted = [...recs].sort((a, b) => {
      if (a.is_selected && !b.is_selected) return -1;
      if (!a.is_selected && b.is_selected) return 1;
      return String(b.created_at || "").localeCompare(String(a.created_at || ""));
    });
    const candidates = sorted.slice(0, 3);

    const taskMeta = (task.metadata || {}) as {
      section_label?: string;
      generated_by?: string;
      choir_role?: string;
      stack_mode?: string;
      choir_source_task_id?: string;
      vocal_scope?: string;
      role_user_set?: boolean;
    };
    const roleLocked = taskMeta.role_user_set === true;
    const fullSongScope = taskMeta.vocal_scope === "full_song";
    // Stack/choir layers: force background typing so Produce never level-matches them like lead/harmony.
    // Metadata markers (generated stacks) always count unless the user set the role; title
    // guessing is whole-word only and skipped for user-set roles and full-song takes.
    const choirByMeta =
      taskMeta.generated_by === "ap_choir" ||
      Boolean(taskMeta.choir_source_task_id) ||
      Boolean(taskMeta.stack_mode);
    const choirByTitle = !roleLocked && !fullSongScope && isChoirTitle(task.title);
    const isChoirLayer = !roleLocked && (choirByMeta || choirByTitle);
    const fullSong = fullSongScope && !isChoirLayer;
    // Full-song takes have no section label (downstream must not treat them as intro/verse).
    const sectionLabel = fullSong
      ? null
      : taskMeta.section_label ||
        task.title ||
        (isChoirLayer ? "Choir background" : null) ||
        task.type ||
        null;
    // Explicit / user-set type wins; full-song takes are the lead unless the user chose otherwise.
    const resolvedTaskType: string | null | undefined = isChoirLayer
      ? taskMeta.choir_role === "double"
        ? "double"
        : "background"
      : fullSong && !roleLocked
        ? "lead"
        : task.type;
    if (fullSong) diagnostics.push(`full_song task=${tid} type=${String(resolvedTaskType || "")}`);
    if (
      resolveLayerRole({
        taskType: resolvedTaskType,
        sectionLabel,
        fullSong,
        roleLocked,
      }) === "unknown"
    ) {
      diagnostics.push(
        `unknown_purpose task=${tid} type=${String(resolvedTaskType || "null")} conservative_treatment`
      );
    }

    // Console clips are what the artist hears in the Console: split pieces, trims, moves,
    // and deleted regions. Render exactly those instead of auto-picking one take per task,
    // which dropped half of a split and could bring back a deleted piece or old take.
    const clips = taskById.has(tid) ? consoleClipsForTask(task, recById, recs) : null;
    if (clips) {
      const taskType = resolvedTaskType;
      const trackFx = buildTrackFx(task);
      let pushed = 0;
      for (const clip of clips) {
        const rec = recById.get(clip.recordingId)!;
        const path = pickPath(rec)!;
        try {
          const buffer = await downloadStorageOrUrl(path);
          const norm = await normalizeToInternalPcm(buffer, path);
          const piece = slicePcm(norm.pcm, clip.offsetMs, clip.endMs - clip.startMs);
          if (piece.left.length === 0) {
            diagnostics.push(`console_clip_empty task=${tid} rec=${rec.id}`);
            continue;
          }
          vocals.push({
            // 24-bit intermediate: no extra quantization before restoration/mix
            buffer: encodeStereoWav(piece, 24),
            pathHint: `${path}#clip${clip.offsetMs}-${clip.endMs - clip.startMs}`,
            taskType,
            sectionLabel,
            startMs: clip.startMs,
            taskId: task.id,
            trackFx,
            fullSong,
            roleLocked,
          });
          placementLog.push({
            taskId: task.id,
            type: String(task.type || ""),
            startMs: clip.startMs,
            path,
            title: task.title,
          });
          pushed++;
        } catch (e) {
          diagnostics.push(
            `console_clip_fail task=${tid} rec=${rec.id}: ${e instanceof Error ? e.message : String(e)}`
          );
        }
      }
      diagnostics.push(`console_clips task=${tid} clips=${clips.length} rendered=${pushed}`);
      if (pushed > 0) continue;
    }

    type Cand = { rec: RecRow; path: string; pcm: Awaited<ReturnType<typeof normalizeToInternalPcm>>["pcm"]; buffer: Buffer };
    const loaded: Cand[] = [];

    for (const rec of candidates) {
      const path = pickPath(rec);
      if (!path) continue;
      try {
        const buffer = await downloadStorageOrUrl(path);
        const norm = await normalizeToInternalPcm(buffer, path);
        loaded.push({ rec, path, pcm: norm.pcm, buffer });
      } catch (e) {
        diagnostics.push(
          `download_fail task=${tid} rec=${rec.id}: ${e instanceof Error ? e.message : String(e)}`
        );
      }
    }
    if (!loaded.length) continue;

    let chosen = loaded[0];
    let compNote = "single_take";

    // Comp only like-for-like takes: durations within 25% of the selected-first take.
    // A much longer take (e.g. a full-song pass) must never be compared/stitched with a
    // short section take — the selected-first rule picks between them instead.
    const refLen = loaded[0].pcm.left.length;
    const pool = loaded.filter((c) => {
      const l = c.pcm.left.length;
      const mx = Math.max(l, refLen);
      return mx > 0 && Math.min(l, refLen) / mx >= 0.75;
    });
    if (pool.length < loaded.length) {
      diagnostics.push(
        `comp_skip_mismatched_length task=${tid} kept=${pool.length} of=${loaded.length} (selected-first)`
      );
    }

    if (pool.length >= 2) {
      try {
        const { scores, index } = pickBestTake(pool.map((c) => ({ pcm: c.pcm })));
        chosen = pool[index];
        compNote = `best_take idx=${index} score=${scores[index].score.toFixed(1)}`;
        // Phrase stitch when 2+ solid takes of similar length
        const lengths = pool.map((c) => c.pcm.left.length);
        const minL = Math.min(...lengths);
        const maxL = Math.max(...lengths);
        const solid = pool.filter((_, i) => scores[i].score > 0 && scores[i].clipRatio < 0.01);
        if (solid.length >= 2 && maxL > 0 && minL / maxL > 0.75) {
          const stitched = stitchBestPhrases(
            solid.map((c) => c.pcm),
            450
          );
          if (stitched.switches >= 1) {
            const wavBuf = encodeStereoWav(stitched.pcm, 24);
            chosen = {
              ...chosen,
              pcm: stitched.pcm,
              buffer: wavBuf,
              path: chosen.path + "#comp",
            };
            compNote = `phrase_comp switches=${stitched.switches} from=${solid.length}`;
          }
        }
      } catch (e) {
        diagnostics.push(`comp_fail task=${tid}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    const meta = (chosen.rec.metadata || {}) as Record<string, unknown>;
    const offsetFromMeta =
      typeof meta.recording_offset_ms === "number" ? (meta.recording_offset_ms as number) : null;
    const placementFromMeta =
      typeof meta.placement_start_ms === "number" ? (meta.placement_start_ms as number) : null;

    const startMs = resolvePlacementStartMs({
      sectionStartMs: task.start_ms,
      recordingOffsetMs:
        typeof chosen.rec.recording_offset_ms === "number"
          ? chosen.rec.recording_offset_ms
          : offsetFromMeta,
      timelineStartMs: chosen.rec.timeline_start_ms,
      placementStartMs: placementFromMeta,
    });

    diagnostics.push(`comp task=${tid} ${compNote} candidates=${loaded.length}`);

    vocals.push({
      buffer: chosen.buffer,
      pathHint: chosen.path,
      // Existing stacks may still be type=harmony from older mapTaskType — coerce to background.
      // Full-song takes: placed at the recording's own placement; task end_ms never trims them.
      taskType: resolvedTaskType,
      sectionLabel,
      startMs,
      taskId: task.id,
      trackFx: buildTrackFx(task),
      fullSong,
      roleLocked,
    });
    placementLog.push({
      taskId: task.id,
      type: String(task.type || ""),
      startMs,
      path: chosen.path,
      title: task.title,
    });
  }

  diagnostics.push(`vocals_loaded=${vocals.length}`);
  if (vocals.length === 0) {
    diagnostics.push(
      `no_vocals_after_plan_matching active_plan_tasks=${selectedTaskIds.length} recordings=${recordings.length} with_path=${withPath.length} takes=${takes.length}`
    );
  }
  if (vocals.length <= 1 && recordings.length > 1) {
    diagnostics.push(
      `WARN_single_vocal_of_many recordings=${recordings.length} takes=${takes.length}`
    );
  }
  return { vocals, placementLog, diagnostics };
}
