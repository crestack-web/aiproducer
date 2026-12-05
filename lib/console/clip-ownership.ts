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
