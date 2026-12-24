/**
 * Per-track vocal guidance resolution (pure, no React, no network).
 *
 * The Console shows guidance for the ONE track the artist clicked to record,
 * based on what that track actually is. This module maps a track's stored
 * role/type (recording_tasks.type, surfaced as ProducerLayer.role) plus its
 * label/section to one of the five guidance parts that already have coaching
 * copy + a Lyria example vocal (lead / double / harmony / adlib / background).
 *
 * Honesty rules:
 * - An explicit role always wins over name guessing, so a lead track never
 *   gets harmony guidance because its title mentions a harmony.
 * - Generic roles ("custom", "vocal", "upload", …) fall back to whole-word
 *   cues in the track name, and are labelled as inferred.
 * - A track we cannot identify gets general guidance, labelled as such —
 *   never a confident part it may not be.
 */
import type { VocalGuidancePart } from "./prompt";

export type GuidanceSource = "role" | "name" | "generic";

export type TrackGuidanceResolution = {
  /** Which part's coaching + example vocal to show. */
  part: VocalGuidancePart;
  /** How the part was decided: stored role, name inference, or generic. */
  source: GuidanceSource;
  /** Human label for the part, e.g. "Harmony", "Intro lead", "General vocal". */
  roleLabel: string;
};

export const GUIDANCE_PART_LABEL: Record<VocalGuidancePart, string> = {
  lead: "Lead",
  double: "Double",
  harmony: "Harmony",
  adlib: "Ad-libs",
  background: "Background",
};

/** Shared AI-guidance on/off preference (Console "AI guide" + Booth menu). */
export const AI_GUIDANCE_PREF_KEY = "ap_ai_guidance_enabled";

/** Default is on, matching the Console AI guide's previous behaviour. */
export function parseAiGuidancePref(raw: string | null | undefined): boolean {
  if (raw === "0" || raw === "false" || raw === "off") return false;
  return true;
}

function norm(v: string | null | undefined): string {
  return String(v || "")
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hasWord(text: string, words: string[]): boolean {
  return words.some((w) => new RegExp(`\\b${w}\\b`).test(text));
}

/**
 * Map an explicit stored role/type to a guidance part.
 * Returns null for generic/unknown roles so the caller can infer from name.
 * Mirrors the planner/relabel vocabularies in lib/layer-model.ts,
 * lib/ap-engine/roles.ts and components/console/relabel-take.tsx.
 */
function partFromRole(role: string): { part: VocalGuidancePart; roleLabel: string } | null {
  const r = norm(role);
  if (!r) return null;
  // Intro/outro vocals are the main line for that section — lead guidance,
  // labelled for the section so it does not read as a generic lead.
  if (hasWord(r, ["intro"])) return { part: "lead", roleLabel: "Intro lead" };
  if (hasWord(r, ["outro"])) return { part: "lead", roleLabel: "Outro lead" };
  if (
    hasWord(r, ["lead", "main", "melody", "spoken"]) ||
    r.includes("emotional take") ||
    r === "transition"
  ) {
    return { part: "lead", roleLabel: "Lead" };
  }
  if (hasWord(r, ["double", "doubles", "doubler", "dub", "dubs"])) {
    return { part: "double", roleLabel: "Double" };
  }
  if (r.includes("harmon") || hasWord(r, ["harm", "hype"])) {
    const label = hasWord(r, ["low", "bottom", "bass"])
      ? "Low harmony"
      : hasWord(r, ["high", "top", "upper"])
        ? "High harmony"
        : "Harmony";
    return { part: "harmony", roleLabel: label };
  }
  if (
    hasWord(r, ["adlib", "adlibs", "chant", "chants", "riff", "riffs"]) ||
    r.includes("ad lib") ||
    r.includes("call response") ||
    hasWord(r, ["call", "response"])
  ) {
    return { part: "adlib", roleLabel: "Ad-libs" };
  }
  if (
    hasWord(r, [
      "background",
      "bgv",
      "bgvs",
      "backing",
      "choir",
      "choirs",
      "stack",
      "stacks",
      "pad",
      "pads",
      "hum",
      "hums",
      "texture",
      "whisper",
      "whispers",
      "sustain",
      "ooh",
      "oohs",
      "ahh",
      "ahhs",
    ])
  ) {
    return { part: "background", roleLabel: hasWord(r, ["choir", "choirs"]) ? "Choir / background" : "Background" };
  }
  return null;
}

/** Whole-word name cues, checked in the same priority as explicit roles. */
function partFromName(name: string): VocalGuidancePart | null {
  const n = norm(name);
  if (!n) return null;
  if (hasWord(n, ["lead", "main", "melody"])) return "lead";
  if (hasWord(n, ["double", "doubles", "doubler", "dub", "dubs"])) return "double";
  if (n.includes("harmon") || hasWord(n, ["harm"])) return "harmony";
  if (
    hasWord(n, ["adlib", "adlibs", "chant", "chants"]) ||
    n.includes("ad lib") ||
    n.includes("call response")
  ) {
    return "adlib";
  }
  if (
    hasWord(n, ["background", "bgv", "bgvs", "backing", "choir", "choirs", "ooh", "oohs", "ahh", "ahhs", "hum", "hums"])
  ) {
    return "background";
  }
  return null;
}

export type TrackGuidanceInput = {
  /** Stored track role/type (ProducerLayer.role / recording_tasks.type). */
  role?: string | null;
  /** Track display name (ProducerLayer.label / task title). */
  label?: string | null;
  /** Musical section, e.g. "Verse 1", "Hook/Chorus". Context only. */
  sectionLabel?: string | null;
};

export function resolveTrackGuidancePart(input: TrackGuidanceInput): TrackGuidanceResolution {
  const fromRole = partFromRole(input.role || "");
  if (fromRole) return { ...fromRole, source: "role" };

  // Generic role: infer from the track's own name. The section label is NOT
  // used for inference — "Chorus" says where, not what part to sing.
  const fromName = partFromName(input.label || "");
  if (fromName) {
    return { part: fromName, source: "name", roleLabel: GUIDANCE_PART_LABEL[fromName] };
  }

  return { part: "lead", source: "generic", roleLabel: "General vocal" };
}

/** One-line context for the panel header: section + tempo when known. */
export function guidanceContextLine(input: {
  sectionLabel?: string | null;
  tempoBpm?: number | null;
}): string | null {
  const bits: string[] = [];
  const section = String(input.sectionLabel || "").trim();
  if (section) bits.push(section);
  if (input.tempoBpm != null && Number.isFinite(input.tempoBpm) && input.tempoBpm > 0) {
    bits.push(`${Math.round(input.tempoBpm)} BPM`);
  }
  return bits.length ? bits.join(" · ") : null;
}
