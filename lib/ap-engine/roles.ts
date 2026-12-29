/**
 * AP vocal roles — maps existing recording task types to production hierarchy.
 * No schema change required; uses task.type / layer-model.
 */

import { normalizeLayerRole } from "@/lib/layer-model";

/** Coerce DB/json values to string before .includes / .toLowerCase */
function asStr(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(asStr).filter(Boolean).join(" ");
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    for (const k of ["name", "label", "type", "value", "id", "title"]) {
      if (typeof o[k] === "string") return o[k] as string;
    }
    try {
      return JSON.stringify(v);
    } catch {
      return "";
    }
  }
  return "";
}

export type VocalRole =
  | "lead"
  | "double"
  | "harmony_high"
  | "harmony_mid"
  | "harmony_low"
  | "adlib"
  | "background"
  | "intro"
  | "outro"
  /**
   * Purpose not identified (custom / audio / instrumental / null / typo /
   * transition / missing task). Conservative treatment: double-level,
   * gentle EQ/dynamics, no pitch polish, no timing shift, no beat duck,
   * no de-ess. Never silently promoted to full lead.
   */
  | "unknown";

export type SongSectionKind =
  | "intro"
  | "verse"
  | "pre_chorus"
  | "chorus"
  | "bridge"
  | "outro"
  | "other";

/** Hierarchy priority (lower = more focal). */
export const ROLE_PRIORITY: Record<VocalRole, number> = {
  lead: 0,
  double: 1,
  harmony_mid: 2,
  harmony_high: 3,
  harmony_low: 4,
  adlib: 5,
  background: 6,
  intro: 7,
  outro: 8,
  unknown: 9,
};

/** Extra role context carried from recording_tasks.metadata. */
export type VocalRoleOptions = {
  /** metadata.vocal_scope === "full_song" — the take is the whole song. */
  fullSong?: boolean;
  /** metadata.role_user_set === true — the user explicitly chose the type. */
  roleLocked?: boolean;
};

/** Planner types (toDbTaskType) that are explicit roles, not generic upload labels. */
const EXPLICIT_PLANNER_TYPES = new Set<string>([
  "lead",
  "main",
  "double",
  "high_harmony",
  "low_harmony",
  "harmony",
  "background",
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
]);

/** True when the type string is an explicit planner role (explicit type wins over name guessing). */
export function isExplicitPlannerType(taskType: string | null | undefined): boolean {
  const t = asStr(taskType).trim().toLowerCase().replace(/-/g, "_");
  return EXPLICIT_PLANNER_TYPES.has(t);
}

/** Make underscores / dashes word boundaries so \b matches "choir_layer" etc. */
function wordText(v: unknown): string {
  return asStr(v).toLowerCase().replace(/[_\-]+/g, " ");
}

const CHOIR_TITLE_RE = /\b(choirs?|oo+h+|ah{2,}|bgvs?|backing)\b/;
const STACK_WORDS_RE = /\b(choirs?|oo+h+|ah{2,}|bgvs?|backing|stacks?|pads?)\b/;
const LEAD_WORDS_RE = /\b(lead|main|melody)\b/;

/** Whole-word choir/backing detection on a task title (never a storage path). */
export function isChoirTitle(title: string | null | undefined): boolean {
  return CHOIR_TITLE_RE.test(wordText(title));
}

export type LayerRoleInput = {
  taskType?: string | null;
  type?: string | null;
  role?: string | null;
  sectionLabel?: string | null;
  fullSong?: boolean;
  roleLocked?: boolean;
};

/**
 * Role for a mix layer. Explicit / user-set / full-song roles are never demoted by
 * name guessing; generic types fall back to whole-word stack detection on
 * type + section label only (storage paths are never inspected).
 */
export function resolveLayerRole(v: LayerRoleInput): VocalRole {
  const raw = asStr(v.taskType || v.type || v.role || "");
  const opts: VocalRoleOptions = {
    fullSong: v.fullSong === true,
    roleLocked: v.roleLocked === true,
  };
  if (opts.fullSong || opts.roleLocked) return resolveVocalRole(raw, null, opts);
  const label = v.sectionLabel || null;
  if (!isExplicitPlannerType(raw)) {
    const text = `${wordText(raw)} ${wordText(label)}`;
    if (STACK_WORDS_RE.test(text) && !LEAD_WORDS_RE.test(text)) return "background";
  }
  return resolveVocalRole(raw, label);
}

/**
 * Map recording_tasks.type (and titles) → mix hierarchy.
 * Covers AP-generated plan types (toDbTaskType lowercases ProductionTaskType):
 *   lead, double, high_harmony, low_harmony, background, adlib, hum, texture,
 *   whisper, call_response, chant, sustain, intro_vocal, outro_vocal, …
 * plus Console uploads / choir stack labels.
 */
export function resolveVocalRole(
  taskType: string | null | undefined,
  sectionLabel?: string | null,
  opts?: VocalRoleOptions | null
): VocalRole {
  // Full-song takes are the lead unless the user explicitly chose another role.
  if (opts?.fullSong === true && opts.roleLocked !== true) return "lead";
  const t = asStr(taskType).toLowerCase().replace(/-/g, "_");
  // Full-song / user-set roles: section text must never change the role.
  const sec =
    opts?.fullSong === true || opts?.roleLocked === true ? "" : asStr(sectionLabel).toLowerCase();
  const blob = `${t} ${sec}`;

  // Intro / outro plan types (intro_vocal, outro_vocal)
  if (t === "intro_vocal" || (t.includes("intro") && !t.includes("lead"))) return "intro";
  if (t === "outro_vocal" || (t.includes("outro") && !t.includes("lead"))) return "outro";

  // Doubles
  if (t.includes("double") || t.includes("doubler") || t.includes("dub")) return "double";

  // Adlibs / call-response / chants
  if (
    t.includes("adlib") ||
    t.includes("ad_lib") ||
    t.includes("call_response") ||
    t.includes("call") ||
    t.includes("response") ||
    t.includes("riff") ||
    t.includes("chant")
  ) {
    return "adlib";
  }

  // Background / texture family (plan: BACKGROUND, HUM, TEXTURE, WHISPER, SUSTAIN)
  if (
    t.includes("background") ||
    t.includes("bgv") ||
    t.includes("ooh") ||
    t.includes("ahh") ||
    t.includes("hum") ||
    t.includes("texture") ||
    t.includes("whisper") ||
    t.includes("sustain") ||
    t.includes("choir") ||
    t.includes("stack") ||
    t.includes("pad")
  ) {
    return "background";
  }

  // Harmonies — high_harmony / low_harmony / harmony
  if (t.includes("harmony") || t.includes("harm") || t === "hype") {
    if (t.includes("high") || t.includes("top") || t.includes("upper")) return "harmony_high";
    if (t.includes("low") || t.includes("bottom") || t.includes("bass") || t.includes("2") || t.includes("second")) {
      return "harmony_low";
    }
    const lr = normalizeLayerRole(taskType);
    if (lr === "harmony2") return "harmony_low";
    return "harmony_mid";
  }

  // Lead / main / emotional take
  if (
    t.includes("lead") ||
    t === "main" ||
    t.includes("melody") ||
    t.includes("emotional_take") ||
    t === "spoken" ||
    normalizeLayerRole(taskType) === "lead"
  ) {
    return "lead";
  }

  // Title / section cues when type is generic ("custom", "vocal", "upload")
  if (blob.includes("double") || blob.includes("dub")) return "double";
  if (blob.includes("adlib") || blob.includes("ad_lib") || blob.includes("call")) return "adlib";
  if (
    blob.includes("harmon") ||
    blob.includes("bgv") ||
    blob.includes("choir") ||
    blob.includes("backing") ||
    blob.includes("whisper") ||
    blob.includes("hum")
  ) {
    if (blob.includes("high") || blob.includes("top")) return "harmony_high";
    if (blob.includes("low") || blob.includes("bottom")) return "harmony_low";
    if (
      blob.includes("background") ||
      blob.includes("choir") ||
      blob.includes("bgv") ||
      blob.includes("backing") ||
      blob.includes("whisper") ||
      blob.includes("hum")
    ) {
      return "background";
    }
    return "harmony_mid";
  }
  if (sec.includes("outro") && !t.includes("lead")) return "outro";
  if (sec.includes("intro") && !t.includes("lead")) return "intro";

  // Unknown purpose (custom/audio/instrumental/null/typo/transition/…):
  // conservative "unknown" treatment, never a fabricated full lead.
  return "unknown";
}

/** Stereo pan bias by role (−1 left … +1 right). Leads stay center. */
export const DEFAULT_ROLE_PAN: Record<VocalRole, number> = {
  lead: 0,
  double: -0.22,
  harmony_high: 0.48,
  harmony_mid: 0.28,
  harmony_low: -0.42,
  adlib: 0.32,
  background: -0.12,
  intro: 0.08,
  outro: -0.08,
  unknown: -0.1,
};

export function resolveSectionKind(label: string | null | undefined, type?: string | null): SongSectionKind {
  const s = `${asStr(label)} ${asStr(type)}`.toLowerCase();
  if (s.includes("pre") && s.includes("chorus")) return "pre_chorus";
  if (s.includes("chorus") || s.includes("hook")) return "chorus";
  if (s.includes("verse")) return "verse";
  if (s.includes("bridge")) return "bridge";
  if (s.includes("intro")) return "intro";
  if (s.includes("outro") || s.includes("end")) return "outro";
  return "other";
}

/**
 * Relative level vs lead — supporting layers sit clearly under.
 * Choir / background protection: stacks must never compete with the lead.
 */
export const DEFAULT_ROLE_GAIN_DB: Record<VocalRole, number> = {
  lead: 0,
  double: -7.5,
  // Generated / stacked harmonies: bed only — never near lead
  harmony_high: -14,
  harmony_mid: -13.5,
  harmony_low: -14.5,
  adlib: -8,
  // True background / Stack choir: almost unnoticeable unless you listen for it
  background: -20,
  intro: -4,
  outro: -3,
  // ~Double level (double is -7.5); fast-produce stack-spread matches double's -4.
  unknown: -7.5,
};

/**
 * 0 = mono center (lead), higher = wider support.
 * Choir protection: keep background width moderate to avoid phase-y mono collapse.
 */
export const DEFAULT_ROLE_WIDTH: Record<VocalRole, number> = {
  lead: 0.02,
  double: 0.32,
  harmony_high: 0.55,
  harmony_mid: 0.48,
  harmony_low: 0.45,
  adlib: 0.55,
  background: 0.52,
  intro: 0.4,
  outro: 0.5,
  unknown: 0.18,
};

export const DEFAULT_ROLE_REVERB: Record<VocalRole, number> = {
  lead: 0.1,
  double: 0.09,
  harmony_high: 0.24,
  harmony_mid: 0.2,
  harmony_low: 0.18,
  adlib: 0.26,
  background: 0.34,
  intro: 0.32,
  outro: 0.36,
  unknown: 0.12,
};

/**
 * Metadata fields that must stay in sync when a take is relabelled
 * ("What is this take?"). Pure so the PATCH route and tests share one mapping.
 * `parent_section_label: null` means delete the key (full-song / no section).
 */
export type RelabelMetadataSync = {
  production_type: string;
  layer_role: string;
  vocal_part: string;
  parent_section_label: string | null;
  category: "song_section" | "production_layer";
  depends_on_lead: boolean;
};

const RELABEL_VOCAL_PART: Record<string, string> = {
  lead: "Lead",
  emotional_take: "Lead",
  double: "Double",
  high_harmony: "Harmony",
  low_harmony: "Harmony",
  harmony: "Harmony",
  background: "Backing",
  choir: "Backing",
  texture: "Backing",
  hum: "Backing",
  call_response: "Response",
  adlib: "Adlib",
  chant: "Adlib",
  whisper: "Texture",
  spoken: "Spoken",
  transition: "Transition",
  sustain: "Sustain",
  intro_vocal: "Intro",
  outro_vocal: "Outro",
};

export function syncedRelabelMetadata(
  nextType: string,
  sectionLabel: string | null | undefined,
  vocalScope?: string | null
): RelabelMetadataSync {
  const t = asStr(nextType).trim().toLowerCase().replace(/-/g, "_") || "custom";
  const section =
    vocalScope === "full_song" ? null : asStr(sectionLabel).trim() || null;
  return {
    production_type: t.toUpperCase(),
    layer_role: t,
    vocal_part: RELABEL_VOCAL_PART[t] || "Vocal",
    parent_section_label: section,
    category: t === "lead" ? "song_section" : "production_layer",
    depends_on_lead: t !== "lead",
  };
}

/**
 * Identical-audio guard (pure): envelope correlation between a candidate
 * layer and the lead at (about) the same placement. A harmony/background
 * layer that is sample-for-sample the lead take (duplicated audio) should
 * be treated as a double, not buried at harmony/background level.
 * Conservative: 20 ms RMS-envelope Pearson r >= 0.995 AND overall RMS ratio
 * within ±10% AND >= 2 s of overlapping active audio. A real harmony sung
 * to the same rhythm does not clear both bars.
 */
export function envelopeIdenticalToLead(
  candidate: { left: Float32Array; right: Float32Array; sampleRate: number },
  lead: { left: Float32Array; right: Float32Array; sampleRate: number },
  /** candidate start minus lead start, ms (alignment offset). */
  startDeltaMs = 0
): { identical: boolean; correlation: number; rmsRatio: number; overlapMs: number } {
  const sr = candidate.sampleRate || lead.sampleRate || 48000;
  const miss = { identical: false, correlation: 0, rmsRatio: 0, overlapMs: 0 };
  if (candidate.sampleRate !== lead.sampleRate) return miss;
  const offset = Math.round((startDeltaMs / 1000) * sr); // candidate index = lead index - offset
  const block = Math.max(64, Math.floor(sr * 0.02));
  const env = (
    pcm: { left: Float32Array; right: Float32Array },
    from: number,
    to: number
  ): number[] => {
    const out: number[] = [];
    for (let s = from; s + block <= to; s += block) {
      let acc = 0;
      for (let i = s; i < s + block; i++) {
        const m = 0.5 * ((pcm.left[i] || 0) + (pcm.right[i] || 0));
        acc += m * m;
      }
      out.push(Math.sqrt(acc / block));
    }
    return out;
  };
  // Overlap region in lead coordinates.
  const leadFrom = Math.max(0, offset);
  const leadTo = Math.min(lead.left.length, candidate.left.length + offset);
  if (leadTo - leadFrom < sr * 2) return { ...miss, overlapMs: Math.max(0, ((leadTo - leadFrom) / sr) * 1000) };
  const a = env(lead, leadFrom, leadTo);
  const b = env(candidate, leadFrom - offset, leadTo - offset);
  const n = Math.min(a.length, b.length);
  if (n < 100) return miss;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i]!;
    mb += b[i]!;
  }
  ma /= n;
  mb /= n;
  let cov = 0;
  let va = 0;
  let vb = 0;
  let active = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i]! - ma;
    const db = b[i]! - mb;
    cov += da * db;
    va += da * da;
    vb += db * db;
    if (a[i]! > 0.01 || b[i]! > 0.01) active++;
  }
  if (va <= 0 || vb <= 0 || active < 50) return miss;
  const correlation = cov / Math.sqrt(va * vb);
  const rmsRatio = mb > 0 ? ma / mb : 0; // lead / candidate envelope means
  const overlapMs = (n * block * 1000) / sr;
  const identical =
    correlation >= 0.995 && rmsRatio >= 0.9 && rmsRatio <= 1.11;
  return { identical, correlation, rmsRatio, overlapMs };
}
