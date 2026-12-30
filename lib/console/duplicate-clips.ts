/**
 * Pure helpers for duplicating a Console track so the copy is fully isolated
 * from the source track (own takes, own clip ids).
 */

export type DuplicateClipInput = {
  id?: string | null;
  start_ms?: number | null;
  end_ms?: number | null;
  recording_id?: string | null;
  offset_ms?: number | null;
};

export type DuplicateClipOutput = {
  id: string;
  start_ms: number;
  end_ms: number;
  recording_id: string;
  offset_ms?: number;
};

/**
 * Metadata keys that describe a track's own clip layout / take state and must not be copied.
 * role_user_set / vocal_scope are stripped too: the duplicate keeps the source
 * type as a hint, but the user never chose a purpose for the copy — it must
 * not inherit a locked role or a full-song scope it may not deserve.
 */
export const DUPLICATE_STRIP_META_KEYS = [
  "console_clips",
  "console_clips_history",
  "media_offset_ms",
  "takes_cleared",
  "role_user_set",
  "role_user_set_at",
  "vocal_scope",
] as const;

/** Shallow copy of task metadata without per-track clip / take state. */
export function stripDuplicateMetadata(meta: unknown): Record<string, unknown> {
  const out: Record<string, unknown> =
    meta && typeof meta === "object" && !Array.isArray(meta) ? { ...(meta as Record<string, unknown>) } : {};
  for (const k of DUPLICATE_STRIP_META_KEYS) delete out[k];
  return out;
}

/**
 * Remap source clips onto the duplicate's new takes.
 * - Clips whose recording_id is in `idMap` get the mapped (new) recording id.
 * - Clips referencing a recording not in `idMap` are dropped (never point at the source's takes).
 * - Every kept clip gets a fresh id from `newIdFn`.
 */
export function remapDuplicateClips(
  srcClips: unknown,
  idMap: ReadonlyMap<string, string> | Record<string, string>,
  newIdFn: () => string
): DuplicateClipOutput[] {
  if (!Array.isArray(srcClips)) return [];
  const lookup = (rid: string): string | undefined =>
    idMap instanceof Map ? idMap.get(rid) : (idMap as Record<string, string>)[rid];
  const out: DuplicateClipOutput[] = [];
  for (const raw of srcClips) {
    if (!raw || typeof raw !== "object") continue;
    const c = raw as DuplicateClipInput;
    const rid = typeof c.recording_id === "string" ? c.recording_id : "";
    if (!rid) continue;
    const mapped = lookup(rid);
    if (!mapped) continue;
    const start = Number(c.start_ms);
    const end = Number(c.end_ms);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const clip: DuplicateClipOutput = {
      id: newIdFn(),
      start_ms: Math.max(0, start),
      end_ms: end,
      recording_id: mapped,
    };
    const off = Number(c.offset_ms);
    if (c.offset_ms != null && Number.isFinite(off) && off >= 0) clip.offset_ms = off;
    out.push(clip);
  }
  return out;
}
