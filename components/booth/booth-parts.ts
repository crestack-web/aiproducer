/** Pure helpers for the Booth song plan cards (no React). */

export type BoothPartState = "done" | "skipped" | "todo";

export type BoothLayerKind = "lead" | "double" | "harmony" | "adlib" | "background";

export type BoothPart = {
  id: string;
  /** Vocal role derived from the task type. Optional so older callers keep compiling. */
  kind?: BoothLayerKind;
  sectionId?: string | null;
  startMs?: number | null;
  endMs?: number | null;
  label: string;
  title: string;
  hint: string | null;
  durationSec: number | null;
  state: BoothPartState;
  optional: boolean;
};

export type BoothPartInput = {
  id: string;
  type?: string | null;
  title?: string | null;
  instruction?: string | null;
  status?: string | null;
  required?: boolean | null;
  start_ms?: number | null;
  end_ms?: number | null;
  section_id?: string | null;
  metadata?: { section_label?: string | null; section_id?: string | null } | null;
};

export function partState(status: string | null | undefined): BoothPartState {
  const s = String(status || "").toLowerCase();
  if (s === "completed" || s === "done" || s === "recorded") return "done";
  if (s === "skipped" || s === "cancelled") return "skipped";
  return "todo";
}

export function toBoothParts(
  rows: BoothPartInput[],
  labelFor: (row: BoothPartInput) => string,
  titleFor: (type: string) => string
): BoothPart[] {
  return [...rows]
    .sort((a, b) => (Number(a.start_ms) || 0) - (Number(b.start_ms) || 0))
    .map((r) => {
      const start = Number(r.start_ms);
      const end = Number(r.end_ms);
      const dur =
        Number.isFinite(start) && Number.isFinite(end) && end > start ? Math.round((end - start) / 1000) : null;
      return {
        id: r.id,
        label: labelFor(r),
        title: r.title?.trim() || titleFor(String(r.type || "")),
        hint: r.instruction?.trim() || null,
        durationSec: dur,
        state: partState(r.status),
        optional: r.required === false,
        kind: layerKind(r.type),
        sectionId: r.section_id ?? r.metadata?.section_id ?? null,
        startMs: Number.isFinite(start) ? start : null,
        endMs: Number.isFinite(end) ? end : null,
      };
    });
}

/** Required parts that still need a take. "Make my song" unlocks at zero. */
export function remainingRequired(parts: BoothPart[]): number {
  return parts.filter((p) => !p.optional && p.state === "todo").length;
}

export function canMakeSong(parts: BoothPart[]): boolean {
  return parts.some((p) => p.state === "done") && remainingRequired(parts) === 0;
}

export function nextPart(parts: BoothPart[]): BoothPart | null {
  return (
    parts.find((p) => !p.optional && p.state === "todo") ||
    parts.find((p) => p.state === "todo") ||
    null
  );
}

export function progressRatio(parts: BoothPart[]): number {
  const counted = parts.filter((p) => p.state !== "skipped");
  if (!counted.length) return 0;
  return counted.filter((p) => p.state === "done").length / counted.length;
}

/** 4-beat count-in length at the song tempo, clamped to a sane range. */
export function countInMs(tempoBpm: number | null | undefined): number {
  const bpm = Number(tempoBpm);
  if (!Number.isFinite(bpm) || bpm <= 0) return 3000;
  return Math.min(4000, Math.max(1500, Math.round((4 * 60000) / bpm)));
}

/** Beats left (4 → 1) for a count-in with `remainingMs` to go. */
export function countInBeatsLeft(remainingMs: number, totalMs: number): number {
  if (remainingMs <= 0) return 0;
  const beatMs = totalMs / 4;
  return Math.min(4, Math.max(1, Math.ceil(remainingMs / beatMs)));
}

export function fmtSeconds(sec: number | null): string {
  if (sec == null) return "";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, "0")}` : `${s}s`;
}

/** Map a task type (LEAD, DOUBLE, HARMONY_HIGH, ADLIB, BACKGROUND, ...) to a booth layer kind. */
export function layerKind(type: string | null | undefined): BoothLayerKind {
  const t = String(type || "").toLowerCase();
  if (t.includes("double") || t.includes("dub")) return "double";
  if (t.includes("harm")) return "harmony";
  if (t.includes("adlib") || t.includes("ad_lib") || t.includes("ad-lib") || t.includes("call") || t.includes("response")) {
    return "adlib";
  }
  if (t.includes("background") || t.includes("bgv") || t.includes("hum") || t.includes("choir") || t.includes("stack")) {
    return "background";
  }
  return "lead";
}

/** The three layers artists can add from the plan, in the order we offer them. */
export const BOOTH_LAYER_OPTIONS: {
  kind: Exclude<BoothLayerKind, "lead" | "background">;
  label: string;
  taskType: string;
  hint: string;
}[] = [
  {
    kind: "double",
    label: "Double",
    taskType: "DOUBLE",
    hint: "Sing the same line again, as close as you can. It makes the part thicker.",
  },
  {
    kind: "harmony",
    label: "Harmony",
    taskType: "HARMONY",
    hint: "Sing the same words a few notes higher or lower, alongside your lead.",
  },
  {
    kind: "adlib",
    label: "Ad-libs",
    taskType: "ADLIB",
    hint: "Short shouts, echoes and runs in the gaps between your lines.",
  },
];

export type BoothPartGroup = BoothPart & { layers: BoothPart[] };

function sameSection(a: BoothPart, b: BoothPart): boolean {
  if (a.sectionId && b.sectionId) return a.sectionId === b.sectionId;
  if (a.startMs == null || b.startMs == null) return false;
  return Math.abs(a.startMs - b.startMs) <= 4000;
}

/**
 * Nest layers (double, harmony, ad-libs, background) under the lead part of the same
 * section so the plan stays a short list. Layers with no matching lead stay top-level.
 * Input order is preserved.
 */
export function groupBoothParts(parts: BoothPart[]): BoothPartGroup[] {
  const groups: BoothPartGroup[] = [];
  const leads: BoothPartGroup[] = [];
  for (const p of parts) {
    if ((p.kind ?? "lead") === "lead") {
      const g: BoothPartGroup = { ...p, layers: [] };
      groups.push(g);
      leads.push(g);
    }
  }
  for (const p of parts) {
    if ((p.kind ?? "lead") === "lead") continue;
    const parent = leads.find((l) => sameSection(l, p));
    if (parent) parent.layers.push(p);
    else groups.push({ ...p, layers: [] });
  }
  // Keep timeline order for top-level rows (orphan layers were appended)
  return groups.sort((a, b) => (Number(a.startMs) || 0) - (Number(b.startMs) || 0));
}

/** Layer options still worth offering for a lead (hide kinds already planned for that section). */
export function availableLayerOptions(group: BoothPartGroup) {
  const have = new Set(group.layers.map((l) => l.kind));
  return BOOTH_LAYER_OPTIONS.filter((o) => !have.has(o.kind));
}
