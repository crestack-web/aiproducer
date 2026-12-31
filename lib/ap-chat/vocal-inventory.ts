/**
 * Vocal inventory for AP Chat — pure counting over server rows.
 *
 * Why this exists (reported 2026-12-31): AP told the artist their vocal
 * tracks had "clips laid out, but no audio or takes" and asked them to
 * re-record a lead they had already recorded. Root cause was in the chat
 * route's recordings query: it selected `placement_start_ms`, which is
 * NOT a column on public.recordings (placement lives in
 * recordings.metadata.placement_start_ms — see the recordings upload
 * route). PostgREST rejects the whole select for one unknown column, the
 * route ignored `error`, and every track silently counted 0 takes.
 *
 * Rules here, so inventory can never lie that way again:
 *  - Select candidates use only real columns, with progressively smaller
 *    fallbacks for schema drift (same pattern as collect-vocals).
 *  - A take counts when it has any audio path, regardless of is_selected
 *    or status. Selection says which take plays, not whether one exists.
 *  - Console clips (recording_tasks.metadata.console_clips) referencing
 *    a recording count as laid-out audio even when that take lost its
 *    is_selected flag (the pre-Produce WAV repair clears it).
 *  - Takes on skipped/cancelled/inactive tasks, and takes whose task is
 *    not in the task list at all, still count toward the project total:
 *    AP must never say "no takes / record first" while takes exist
 *    anywhere in the project.
 */

export type InventoryTaskRow = {
  id?: unknown;
  status?: unknown;
  active?: unknown;
  start_ms?: unknown;
  end_ms?: unknown;
  metadata?: unknown;
};

export type InventoryRecordingRow = {
  id?: unknown;
  task_id?: unknown;
  audio_path?: unknown;
  original_audio_path?: unknown;
  original_path?: unknown;
  processed_path?: unknown;
  is_selected?: unknown;
  status?: unknown;
  duration_ms?: unknown;
  timeline_start_ms?: unknown;
  timeline_end_ms?: unknown;
  metadata?: unknown;
};

/**
 * Column lists for the recordings select, richest first. Every name here
 * is a real column (init + audio_pipeline + section_aware migrations);
 * placement_start_ms deliberately absent — it is metadata, not a column.
 */
export const RECORDING_SELECT_CANDIDATES = [
  "id, task_id, audio_path, original_audio_path, is_selected, status, duration_ms, timeline_start_ms, timeline_end_ms, metadata",
  "id, task_id, audio_path, original_audio_path, is_selected, duration_ms, timeline_start_ms, timeline_end_ms, metadata",
  "id, task_id, audio_path, is_selected, duration_ms, timeline_start_ms, metadata",
  "id, task_id, audio_path, is_selected",
  "id, task_id, audio_path",
] as const;

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}
function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}
function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

/** Any stored path means the take's audio exists, selected or not. */
export function recordingAudioPath(rec: InventoryRecordingRow): string | null {
  return (
    str(rec.audio_path) ||
    str(rec.original_audio_path) ||
    str(rec.original_path) ||
    str(rec.processed_path)
  );
}

export type TaskInventory = {
  taskId: string;
  /** Takes with audio on this task, any selection/status. */
  takeCount: number;
  selectedTakeCount: number;
  /** Console clips laid out on this task. */
  clipCount: number;
  /** Clips whose recording row was found with audio. */
  resolvedClipCount: number;
  /** Distinct takes referenced by console clips (selected or not). */
  clipReferencedTakeCount: number;
  hasAudio: boolean;
  clipStartMs: number | null;
  clipEndMs: number | null;
};

export type VocalInventory = {
  byTask: Map<string, TaskInventory>;
  /** All takes with audio in the project, incl. inactive/orphan tasks. */
  totalTakes: number;
  selectedTakes: number;
  totalClips: number;
  resolvedClips: number;
  clipReferencedTakes: number;
  tracksWithAudio: number;
  /** Takes whose task is missing from the task list. */
  orphanTakes: number;
  hasVocal: boolean;
  /** Best listen target: selected take, else clip take, else any take. */
  representativePath: string | null;
};

function emptyTask(taskId: string): TaskInventory {
  return {
    taskId,
    takeCount: 0,
    selectedTakeCount: 0,
    clipCount: 0,
    resolvedClipCount: 0,
    clipReferencedTakeCount: 0,
    hasAudio: false,
    clipStartMs: null,
    clipEndMs: null,
  };
}

function widenSpan(t: TaskInventory, start: number | null, end: number | null) {
  if (start !== null) {
    t.clipStartMs = t.clipStartMs === null ? start : Math.min(t.clipStartMs, start);
  }
  if (end !== null && (start === null || end > start)) {
    t.clipEndMs = t.clipEndMs === null ? end : Math.max(t.clipEndMs, end);
  }
}

export function buildVocalInventory(
  tasks: InventoryTaskRow[],
  recordings: InventoryRecordingRow[]
): VocalInventory {
  const byTask = new Map<string, TaskInventory>();
  const taskIds = new Set<string>();
  for (const task of tasks) {
    const id = str(task.id);
    if (!id) continue;
    taskIds.add(id);
    if (!byTask.has(id)) byTask.set(id, emptyTask(id));
  }

  const recById = new Map<string, InventoryRecordingRow>();
  let totalTakes = 0;
  let selectedTakes = 0;
  let orphanTakes = 0;
  let selectedPath: string | null = null;
  let anyPath: string | null = null;

  for (const rec of recordings) {
    const id = str(rec.id);
    if (id) recById.set(id, rec);
    const path = recordingAudioPath(rec);
    if (!path) continue;
    // Count regardless of is_selected/status: existence ≠ selection.
    totalTakes++;
    if (!anyPath) anyPath = path;
    const selected = rec.is_selected === true;
    if (selected) {
      selectedTakes++;
      if (!selectedPath) selectedPath = path;
    }
    const taskId = str(rec.task_id);
    if (!taskId || !taskIds.has(taskId)) {
      orphanTakes++;
      continue;
    }
    const t = byTask.get(taskId) as TaskInventory;
    t.takeCount++;
    if (selected) t.selectedTakeCount++;
    const meta = asRecord(rec.metadata);
    const start =
      num(meta.placement_start_ms) ?? num(rec.timeline_start_ms);
    const end =
      num(rec.timeline_end_ms) ??
      (start !== null && num(rec.duration_ms)
        ? start + (num(rec.duration_ms) as number)
        : null);
    widenSpan(t, start, end);
  }

  // Console clip layout: clips reference takes by recording_id. A clip
  // whose take exists with audio is laid-out vocal audio even when the
  // take is unselected (WAV-repair deselection) or its status is odd.
  let totalClips = 0;
  let resolvedClips = 0;
  const clipReferenced = new Set<string>();
  let clipPath: string | null = null;
  for (const task of tasks) {
    const taskId = str(task.id);
    if (!taskId) continue;
    const raw = asRecord(task.metadata).console_clips;
    if (!Array.isArray(raw) || raw.length === 0) continue;
    const t = byTask.get(taskId) as TaskInventory;
    for (const c of raw as Array<Record<string, unknown>>) {
      if (!c || typeof c !== "object") continue;
      totalClips++;
      t.clipCount++;
      const rid = str(c.recording_id);
      const rec = rid ? recById.get(rid) : undefined;
      const path = rec ? recordingAudioPath(rec) : null;
      if (rid && path) {
        resolvedClips++;
        t.resolvedClipCount++;
        if (!clipReferenced.has(rid)) {
          clipReferenced.add(rid);
          t.clipReferencedTakeCount++;
        }
        if (!clipPath) clipPath = path;
      }
      widenSpan(t, num(c.start_ms), num(c.end_ms));
    }
  }

  let tracksWithAudio = 0;
  for (const t of byTask.values()) {
    t.hasAudio = t.takeCount > 0 || t.resolvedClipCount > 0;
    if (t.hasAudio) tracksWithAudio++;
  }

  return {
    byTask,
    totalTakes,
    selectedTakes,
    totalClips,
    resolvedClips,
    clipReferencedTakes: clipReferenced.size,
    tracksWithAudio,
    orphanTakes,
    hasVocal: totalTakes > 0 || resolvedClips > 0,
    representativePath: selectedPath || clipPath || anyPath,
  };
}

/** Recording ids referenced by any task's console clips (for refetch). */
export function clipReferencedRecordingIds(tasks: InventoryTaskRow[]): string[] {
  const ids = new Set<string>();
  for (const task of tasks) {
    const raw = asRecord(task.metadata).console_clips;
    if (!Array.isArray(raw)) continue;
    for (const c of raw as Array<Record<string, unknown>>) {
      const rid = c && typeof c === "object" ? str(c.recording_id) : null;
      if (rid) ids.add(rid);
    }
  }
  return [...ids];
}
