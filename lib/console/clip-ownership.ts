/**
 * Pure helpers for Console clip ownership.
 *
 * A Console track (recording_task) stores its DAW regions in metadata.console_clips.
 * Each clip may reference a recording (take) by recording_id. A clip must only ever
 * drive selection / placement of recordings that belong to the SAME task; otherwise
 * editing a duplicated track rewrites the original track's takes.
 */

export type ConsoleClipLike = {
  id: string;
  start_ms: number;
  end_ms: number;
  recording_id?: string | null;
  offset_ms?: number;
};

/** Unique, non-empty recording ids referenced by a clip list (first-seen order). */
export function clipRecordingIds(clips: ReadonlyArray<{ recording_id?: string | null }>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of clips) {
    const rid = c?.recording_id;
    if (typeof rid === "string" && rid.length > 0 && !seen.has(rid)) {
      seen.add(rid);
      out.push(rid);
    }
  }
  return out;
}

/**
 * Split the recording ids referenced by `clips` into those owned by the task
 * (present in `ownedIds`) and foreign ones (belonging to some other task).
 */
export function filterOwnedClipRecordingIds(
  clips: ReadonlyArray<{ recording_id?: string | null }>,
  ownedIds: Iterable<string>
): { owned: string[]; foreign: string[] } {
  const ownedSet = new Set<string>(ownedIds);
  const owned: string[] = [];
  const foreign: string[] = [];
  for (const rid of clipRecordingIds(clips)) {
    if (ownedSet.has(rid)) owned.push(rid);
    else foreign.push(rid);
  }
  return { owned, foreign };
}

/**
 * Client-side placeholder ids. The Console gives freshly split halves ids like
 * "local-L-<ts>" / "local-R-<ts>" until their uploads return real recording ids.
 * These must never be persisted as a clip id or recording_id.
 */
export const LOCAL_CLIP_ID_PREFIX = "local-";

export function isLocalClipId(id: unknown): id is string {
  return typeof id === "string" && id.startsWith(LOCAL_CLIP_ID_PREFIX);
}

/** True when any clip still carries a local placeholder id (as id or recording_id). */
export function hasLocalClipIds(
  clips: ReadonlyArray<{ id?: string | null; recording_id?: string | null }>
): boolean {
  return clips.some((c) => isLocalClipId(c?.id) || isLocalClipId(c?.recording_id));
}

/** Unique local placeholder ids referenced by a clip list (ids and recording_ids). */
export function localClipKeys(
  clips: ReadonlyArray<{ id?: string | null; recording_id?: string | null }>
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of clips) {
    for (const v of [c?.recording_id, c?.id]) {
      if (isLocalClipId(v) && !seen.has(v)) {
        seen.add(v);
        out.push(v);
      }
    }
  }
  return out;
}

/**
 * Server side: replace local placeholder ids with this task's real recording ids.
 * `clientIdToRecordingId` maps recordings.metadata.client_clip_id -> recordings.id for the
 * task's own recordings. A clip whose local id cannot be resolved is reported in
 * `unresolved` (and left unchanged) so the caller can refuse to persist the layout.
 * Saved clips use the recording id as their clip id (same convention as the Console).
 */
export function resolveLocalClipIds<T extends { id: string; recording_id?: string | null }>(
  clips: ReadonlyArray<T>,
  clientIdToRecordingId: ReadonlyMap<string, string>
): { clips: T[]; unresolved: string[] } {
  const unresolved: string[] = [];
  const out: T[] = clips.map((c) => {
    const idLocal = isLocalClipId(c.id);
    const ridLocal = isLocalClipId(c.recording_id);
    if (!idLocal && !ridLocal) return { ...c };
    const rid =
      (ridLocal ? clientIdToRecordingId.get(c.recording_id as string) : undefined) ??
      (idLocal ? clientIdToRecordingId.get(c.id) : undefined) ??
      (!ridLocal && typeof c.recording_id === "string" && c.recording_id ? c.recording_id : undefined);
    if (!rid) {
      unresolved.push(ridLocal ? (c.recording_id as string) : c.id);
      return { ...c };
    }
    return { ...c, id: idLocal ? rid : c.id, recording_id: rid };
  });
  return { clips: out, unresolved };
}

/**
 * Client side: swap local placeholder ids in an outgoing clip payload for the saved
 * clip/recording ids (looked up by local id). Clips without a known mapping are left as-is;
 * use hasLocalClipIds on the result to decide whether the payload is safe to send.
 */
export function remapLocalClipPayload<T extends { id: string; recording_id?: string | null }>(
  clips: ReadonlyArray<T>,
  lookup: (localId: string) => { id: string; recordingId: string | null } | undefined
): T[] {
  return clips.map((c) => {
    const hit =
      (isLocalClipId(c.id) ? lookup(c.id) : undefined) ||
      (isLocalClipId(c.recording_id) ? lookup(c.recording_id as string) : undefined);
    if (!hit) return { ...c };
    const recordingId =
      hit.recordingId ?? (isLocalClipId(c.recording_id) ? null : (c.recording_id ?? null));
    return { ...c, id: isLocalClipId(c.id) ? hit.id : c.id, recording_id: recordingId };
  });
}

export type ClipSelectionPlan =
  | { ok: true; select: string[] }
  | { ok: false; reason: "no_owned_take" };

/**
 * Selection rule for a saved clip layout: exactly the takes referenced by the clips that
 * belong to the task are selected. A non-empty layout that references none of the task's
 * own takes is invalid (it would leave the track with clips but no selected take).
 * An empty layout is valid and does not drive selection.
 */
export function planClipSelection(
  clips: ReadonlyArray<{ recording_id?: string | null }>,
  ownedIds: Iterable<string>
): ClipSelectionPlan {
  if (clips.length === 0) return { ok: true, select: [] };
  const { owned } = filterOwnedClipRecordingIds(clips, ownedIds);
  if (owned.length === 0) return { ok: false, reason: "no_owned_take" };
  return { ok: true, select: owned };
}

export type ClipsHistoryEntry = { at: string; clips: unknown };

/**
 * Append the previous console_clips value to a history list, keeping the newest `max`
 * entries. Returns a new array; inputs are not mutated. A non-array `prev` is skipped.
 */
export function pushClipsHistory(
  prev: unknown,
  history: unknown,
  max = 20,
  at: string = new Date().toISOString()
): ClipsHistoryEntry[] {
  const base: ClipsHistoryEntry[] = Array.isArray(history)
    ? (history.filter(
        (h) => h && typeof h === "object" && !Array.isArray(h) && "clips" in (h as Record<string, unknown>)
      ) as ClipsHistoryEntry[])
    : [];
  const next = Array.isArray(prev) ? [...base, { at, clips: prev }] : [...base];
  const cap = Math.max(0, Math.floor(max));
  return cap === 0 ? [] : next.slice(-cap);
}
