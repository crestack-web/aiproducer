/**
 * Pure identification helpers for Console takes.
 *
 * A take row must answer "which performance is this?" without guessing:
 * section · role · take number · duration · when it was recorded, plus
 * whether it is the one actually on the timeline and whether analysis
 * rates it best. `is_selected` alone is NOT timeline truth — the clip's
 * recordingId is (see isTakeOnTimeline).
 */
import { scoreTakeAssessment } from "./audio/console-editing";

export type ConsoleTakeLike = {
  id: string;
  take_number?: number | null;
  created_at?: string | null;
  duration_ms?: number | null;
  is_selected?: boolean | null;
  audio_url?: string | null;
  status?: string | null;
  /** GET /recordings placement fields (present on the wire, may be null). */
  timeline_start_ms?: number | null;
  timeline_end_ms?: number | null;
  recording_offset_ms?: number | null;
  placement_start_ms?: number | null;
  metadata?: Record<string, unknown> | null;
};

export type TakeLayerLike = {
  label?: string | null;
  role?: string | null;
  sectionLabel?: string | null;
  /** True section (metadata.section_label), not a title/type fallback. */
  purposeSection?: string | null;
  /** metadata.vocal_scope: "full_song" | "section" | null. */
  vocalScope?: string | null;
  /** metadata.role_user_set — the artist confirmed the purpose. */
  purposeConfirmed?: boolean | null;
};

export type TakeClipLike = {
  id?: string | null;
  recordingId?: string | null;
};

export type TakeLabelContext = {
  /** All takes on the track — needed to dedupe/derive display numbers. */
  takes?: readonly ConsoleTakeLike[];
  /** Clips currently on the track lane (timeline truth). */
  clips?: readonly TakeClipLike[];
  selectedClipId?: string | null;
  bestTakeId?: string | null;
  now?: Date;
};

/** "0:24", "1:05", "1:02:03"; null/invalid → null (never invent a length). */
export function formatTakeDuration(durationMs: number | null | undefined): string | null {
  const ms = Number(durationMs);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const totalSec = Math.round(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * "Today 14:02" · "Yesterday 09:15" · "Tue 14:02" (within the last week) ·
 * "3 Dec 14:02" · "3 Dec 2025 14:02" (other years). Invalid → null.
 */
export function formatTakeDate(
  createdAt: string | null | undefined,
  now: Date = new Date()
): string | null {
  if (!createdAt) return null;
  const d = new Date(createdAt);
  if (Number.isNaN(d.getTime())) return null;
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const dayDiff = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (dayDiff === 0) return `Today ${time}`;
  if (dayDiff === 1) return `Yesterday ${time}`;
  if (dayDiff > 1 && dayDiff < 7) return `${WEEKDAYS[d.getDay()]} ${time}`;
  const date = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? `${date} ${time}` : `${date} ${d.getFullYear()} ${time}`;
}

function createdAtMs(take: ConsoleTakeLike): number {
  const t = take.created_at ? new Date(take.created_at).getTime() : NaN;
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
}

/** Oldest → newest; undated takes keep their input order at the end. */
export function sortTakesChronological<T extends ConsoleTakeLike>(takes: readonly T[]): T[] {
  return takes
    .map((take, index) => ({ take, index }))
    .sort((a, b) => createdAtMs(a.take) - createdAtMs(b.take) || a.index - b.index)
    .map(({ take }) => take);
}

/**
 * Display number for a take. take_number is assigned from a row count, so
 * concurrent uploads can duplicate it and older rows may have none. When the
 * stored numbers are unique positive integers they are shown as-is; any
 * duplicate/null falls back to the chronological ordinal (1 = first recorded)
 * for the whole set, so numbers in one list never collide.
 */
export function takeDisplayNumber(
  take: ConsoleTakeLike,
  takes: readonly ConsoleTakeLike[] = [take]
): number {
  const list = takes.length ? takes : [take];
  const stored = list.map((t) => t.take_number);
  const allUsable =
    stored.every((n) => typeof n === "number" && Number.isInteger(n) && n > 0) &&
    new Set(stored).size === stored.length;
  if (allUsable && typeof take.take_number === "number") return take.take_number;
  const ordered = sortTakesChronological(list);
  const idx = ordered.findIndex((t) => t.id === take.id);
  return idx >= 0 ? idx + 1 : ordered.length + 1;
}

/**
 * Timeline truth: a take is on the timeline when a clip on the lane carries
 * its recording id (clip id is set to the take id on select). With no clips
 * supplied, fall back to the selected clip id only — never is_selected,
 * which can point at a take the timeline no longer uses.
 */
export function isTakeOnTimeline(
  take: ConsoleTakeLike,
  clips: readonly TakeClipLike[] = [],
  selectedClipId?: string | null
): boolean {
  if (clips.length) {
    return clips.some((c) => c.recordingId === take.id || c.id === take.id);
  }
  return Boolean(selectedClipId) && selectedClipId === take.id;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asNumber(v: unknown): number | null {
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) ? n : null;
}

/**
 * Score a take from whatever analysis is already persisted on it
 * (metadata.analysis + metadata.producer_recommendation, written by the
 * analyze route), via the same scoreTakeAssessment ranking Best take uses.
 * Explicit score fields win when present. Null = no evidence, not zero:
 * an unanalysed take must not look worse than an analysed bad one.
 */
export function takeAssessmentScore(take: ConsoleTakeLike): number | null {
  const meta = asRecord(take.metadata);
  if (!meta) return null;
  const explicit =
    asNumber(meta.quality_score) ?? asNumber(meta.score) ?? asNumber(meta.take_score);
  if (explicit != null) return explicit;
  const analysis = asRecord(meta.analysis);
  const recommendation = asRecord(meta.producer_recommendation);
  if (!analysis && !recommendation) return null;
  const quality = asRecord(analysis?.quality);
  const timing = asRecord(analysis?.timing);
  return scoreTakeAssessment({
    action: typeof recommendation?.action === "string" ? recommendation.action : null,
    confidence: asNumber(recommendation?.confidence),
    clippingDetected: typeof quality?.clippingDetected === "boolean" ? quality.clippingDetected : null,
    silenceDetected: typeof quality?.silenceDetected === "boolean" ? quality.silenceDetected : null,
    onsetDeviationMs: asNumber(timing?.onsetDeviationMs),
  });
}

/**
 * Best take id from persisted analysis only. Needs at least two scored takes
 * and a strict winner — a single analysed take, or a tie, earns no badge.
 */
export function bestTakeId(takes: readonly ConsoleTakeLike[]): string | null {
  const scored = takes
    .map((take) => ({ id: take.id, score: takeAssessmentScore(take) }))
    .filter((s): s is { id: string; score: number } => s.score != null);
  if (scored.length < 2) return null;
  scored.sort((a, b) => b.score - a.score);
  return scored[0].score > scored[1].score ? scored[0].id : null;
}

/** "lead" → "Lead", "high_harmony" → "High harmony", "bgv" → "BGV". */
export function formatTakeRole(role: string | null | undefined): string | null {
  const raw = String(role || "").trim();
  if (!raw) return null;
  if (/^(bgv|ai)$/i.test(raw)) return raw.toUpperCase();
  const words = raw.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : null;
}

function cleanPart(v: string | null | undefined): string | null {
  const s = String(v || "").trim();
  return s ? s : null;
}

/** Header context for a track's takes: "Chorus · Lead · Chorus Lead". */
export function formatTakeContext(layer: TakeLayerLike | null | undefined): string {
  const section = cleanPart(layer?.sectionLabel);
  const role = formatTakeRole(layer?.role);
  const label = cleanPart(layer?.label);
  const parts: string[] = [];
  for (const part of [section, role, label]) {
    if (part && !parts.some((p) => p.toLowerCase() === part.toLowerCase())) parts.push(part);
  }
  return parts.join(" · ");
}

/**
 * Full identification line, e.g.
 * "Chorus · Lead · Take 3 · 0:24 · Tue 14:02 · ★ best · ● on timeline".
 * Parts with no evidence are omitted rather than invented.
 */
export function formatTakeLabel(
  take: ConsoleTakeLike,
  layer: TakeLayerLike | null | undefined,
  ctx: TakeLabelContext = {}
): string {
  const parts: string[] = [];
  const section = cleanPart(layer?.sectionLabel);
  const role = formatTakeRole(layer?.role);
  if (section) parts.push(section);
  if (role && role.toLowerCase() !== section?.toLowerCase()) parts.push(role);
  parts.push(`Take ${takeDisplayNumber(take, ctx.takes ?? [take])}`);
  const duration = formatTakeDuration(take.duration_ms);
  if (duration) parts.push(duration);
  const date = formatTakeDate(take.created_at, ctx.now ?? new Date());
  if (date) parts.push(date);
  if (ctx.bestTakeId && ctx.bestTakeId === take.id) parts.push("★ best");
  if (isTakeOnTimeline(take, ctx.clips ?? [], ctx.selectedClipId)) parts.push("● on timeline");
  else if (take.is_selected) parts.push("selected");
  return parts.join(" · ");
}

/* ——— Purpose: what AP should treat this take as when producing/mixing ———
 * Purpose lives on the track (recording_tasks.type + metadata.section_label /
 * vocal_scope / role_user_set), so every take on a track shares it. The chips
 * in the takes panel write it through the existing relabel PATCH; Produce
 * reads it for role hierarchy (lead front, harmonies wide, ad-libs spaced). */

export type TakePurposeId = "lead" | "double" | "harmony" | "adlib" | "background" | "choir";

export type TakePurposeOption = {
  id: TakePurposeId;
  label: string;
  /** recording_tasks.type written by the relabel PATCH for this purpose. */
  relabelType: string;
};

export const TAKE_PURPOSES: readonly TakePurposeOption[] = [
  { id: "lead", label: "Lead", relabelType: "lead" },
  { id: "double", label: "Double", relabelType: "double" },
  { id: "harmony", label: "Harmony", relabelType: "high_harmony" },
  { id: "adlib", label: "Ad-lib", relabelType: "adlib" },
  { id: "background", label: "Background", relabelType: "background" },
  { id: "choir", label: "Choir", relabelType: "choir" },
];

export function takePurposeLabel(id: TakePurposeId | null | undefined): string | null {
  return TAKE_PURPOSES.find((p) => p.id === id)?.label ?? null;
}

export type TakePurposeInfo = {
  purpose: TakePurposeId | null;
  /** confirmed = artist set it (role_user_set); inferred = AP's best guess; unknown = no evidence. */
  source: "confirmed" | "inferred" | "unknown";
  section: string | null;
  fullSong: boolean;
};

const GENERIC_ROLES = new Set(["", "custom", "vocal", "vocals", "upload", "uploaded", "track", "unknown", "other", "take"]);

function purposeFromRole(role: string): TakePurposeId | null {
  const t = role.toLowerCase().replace(/[-\s]+/g, "_");
  if (!t || GENERIC_ROLES.has(t)) return null;
  if (t.includes("choir") || t === "bgv" || t.includes("backing") || t.includes("ooh") || t.includes("ahh") || t.includes("stack") || t.includes("pad")) return "choir";
  if (t.includes("double") || t.includes("doubler")) return "double";
  if (t.includes("harmony") || t.includes("harm")) return "harmony";
  if (t.includes("adlib") || t.includes("ad_lib") || t.includes("call_response") || t.includes("chant")) return "adlib";
  if (t.includes("background") || t.includes("hum") || t.includes("texture") || t.includes("whisper") || t.includes("sustain")) return "background";
  if (t.includes("lead") || t === "main" || t.includes("melody") || t.includes("emotional_take") || t === "spoken" || t.includes("intro_vocal") || t.includes("outro_vocal")) return "lead";
  return null;
}

function purposeFromLabel(label: string): TakePurposeId | null {
  const text = ` ${label.toLowerCase().replace(/[_-]+/g, " ")} `;
  if (/\b(choirs?|bgvs?|backing|oohs?|ahhs?)\b/.test(text)) return "choir";
  if (/\b(doubles?|doubler)\b/.test(text)) return "double";
  if (/\b(harmon(y|ies)|harm)\b/.test(text)) return "harmony";
  if (/\b(ad ?libs?|call (and|&) response|chants?)\b/.test(text)) return "adlib";
  if (/\b(background|texture|whisper|hum)\b/.test(text)) return "background";
  if (/\b(lead|main|melody)\b/.test(text)) return "lead";
  return null;
}

/**
 * What AP currently believes this track's takes are for. An explicit planner
 * type or a clear label cue is an inference ("AP thinks: Harmony") until the
 * artist confirms it; a generic upload with no cues is honestly unknown —
 * Produce would otherwise default it to lead and mix it front and centre.
 */
export function inferTakePurpose(layer: TakeLayerLike | null | undefined): TakePurposeInfo {
  const fullSong = layer?.vocalScope === "full_song";
  const section = fullSong ? "Full song" : cleanPart(layer?.purposeSection) ?? null;
  const fromRole = purposeFromRole(String(layer?.role || ""));
  const purpose =
    fromRole ??
    purposeFromLabel(`${layer?.label || ""} ${layer?.sectionLabel || ""}`) ??
    (fullSong ? "lead" : null);
  if (!purpose) return { purpose: null, source: "unknown", section, fullSong };
  return {
    purpose,
    source: layer?.purposeConfirmed ? "confirmed" : "inferred",
    section,
    fullSong,
  };
}

/** "Harmony · Chorus", "Lead · Full song", or null when unknown. */
export function formatTakePurpose(info: TakePurposeInfo): string | null {
  const label = takePurposeLabel(info.purpose);
  if (!label) return null;
  return info.section ? `${label} · ${info.section}` : label;
}

export function purposeConfirmation(info: TakePurposeInfo): string {
  const label = (takePurposeLabel(info.purpose) || "vocal").toLowerCase();
  if (info.fullSong) return `Saved — Produce will treat this as the full-song ${label}.`;
  if (info.section) return `Saved — Produce will treat this as the ${info.section} ${label}.`;
  return `Saved — Produce will treat this as ${label}.`;
}
